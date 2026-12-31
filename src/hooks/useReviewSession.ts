"use client";

import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useReducer,
  useRef,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import {
  createNewCardProgress,
  getNextStates,
  progressFromCard,
} from "@/lib/fsrs/scheduler";
import type {
  ReviewCard,
  ReviewSessionState,
  ReviewAction,
  CardProgress,
  PendingMutation,
  VocabularyWord,
} from "@/types";

const initialState: ReviewSessionState = {
  queue: [],
  currentIndex: 0,
  isRevealed: false,
  history: [],
  pendingMutations: [],
  isComplete: false,
  isLoading: true,
};

/**
 * Interleave New cards (newest first) 1:1 with Due/Forgot cards (most urgent first)
 * so neither bucket floods the top of the queue.
 */
function buildOptimalQueue(
  newCards: ReviewCard[],
  dueCards: ReviewCard[]
): ReviewCard[] {
  const queue: ReviewCard[] = [];
  const maxLen = Math.max(newCards.length, dueCards.length);
  for (let i = 0; i < maxLen; i++) {
    if (i < newCards.length) queue.push(newCards[i]);
    if (i < dueCards.length) queue.push(dueCards[i]);
  }
  return queue;
}

function reviewReducer(
  state: ReviewSessionState,
  action: ReviewAction
): ReviewSessionState {
  switch (action.type) {
    case "SET_QUEUE":
      return {
        ...state,
        queue: action.queue,
        currentIndex: 0,
        isRevealed: false,
        history: [],
        isLoading: false,
        isComplete: action.queue.length === 0,
      };

    case "RESET":
      return initialState;

    case "SET_LOADING":
      return { ...state, isLoading: action.isLoading };

    case "REVEAL":
      return { ...state, isRevealed: true };

    case "TOGGLE_REVEAL":
      return { ...state, isRevealed: !state.isRevealed };

    case "NAVIGATE": {
      const newIndex =
        action.direction === "next"
          ? Math.min(state.currentIndex + 1, state.queue.length - 1)
          : Math.max(state.currentIndex - 1, 0);
      if (newIndex === state.currentIndex) return state;
      return { ...state, currentIndex: newIndex, isRevealed: false };
    }

    case "ADD_WORDS": {
      const existingIds = new Set(state.queue.map((item) => item.word.id));
      const newItems: ReviewCard[] = action.words
        .filter((w) => w?.id && !existingIds.has(w.id))
        .map((word) => ({
          word,
          progress: createNewCardProgress(
            action.userId,
            word.id,
            word.created_at
          ),
        }));
      if (newItems.length === 0) return state;

      const insertAt = Math.min(state.currentIndex, state.queue.length);
      const updatedQueue = [
        ...state.queue.slice(0, insertAt),
        ...newItems,
        ...state.queue.slice(insertAt),
      ];
      return {
        ...state,
        queue: updatedQueue,
        isComplete: false,
      };
    }

    case "UPDATE_WORD": {
      const updatedQueue = state.queue.map((item) =>
        item.word.id === action.word.id
          ? { ...item, word: action.word }
          : item
      );
      return { ...state, queue: updatedQueue };
    }

    case "REMOVE_WORD": {
      const removedBeforeCurrent = state.queue
        .slice(0, state.currentIndex)
        .filter((item) => item.word.id === action.wordId).length;
      const updatedQueue = state.queue.filter(
        (item) => item.word.id !== action.wordId
      );
      const nextIndex = Math.max(0, state.currentIndex - removedBeforeCurrent);
      return {
        ...state,
        queue: updatedQueue,
        currentIndex: nextIndex,
        isRevealed: false,
        history: state.history.filter((h) => h.card.word.id !== action.wordId),
        isComplete: nextIndex >= updatedQueue.length,
      };
    }

    case "GRADE": {
      const currentCard = state.queue[state.currentIndex];
      if (!currentCard) return state;

      const updatedCard: ReviewCard = {
        ...currentCard,
        progress: action.newProgress,
      };

      const updatedQueue = [...state.queue];
      updatedQueue[state.currentIndex] = updatedCard;

      // Re-queue failed ("Forgot" / rating 1) cards at the end of the session
      const shouldRequeue = action.rating === 1;
      if (shouldRequeue) {
        updatedQueue.push(updatedCard);
      }

      const historyEntry = {
        card: currentCard,
        previousProgress: { ...currentCard.progress },
        wasRequeued: shouldRequeue,
      };

      const mutation: PendingMutation = {
        id: `${currentCard.word.id}-${Date.now()}-${Math.random()}`,
        userId: currentCard.progress.user_id,
        wordId: currentCard.word.id,
        updates: {
          due_date: action.newProgress.due_date,
          stability: action.newProgress.stability,
          difficulty: action.newProgress.difficulty,
          elapsed_days: action.newProgress.elapsed_days,
          scheduled_days: action.newProgress.scheduled_days,
          reps: action.newProgress.reps,
          lapses: action.newProgress.lapses,
          state: action.newProgress.state,
          last_review: action.newProgress.last_review,
          mastered_at: action.newProgress.mastered_at,
        },
      };

      const nextIndex = state.currentIndex + 1;

      return {
        ...state,
        queue: updatedQueue,
        currentIndex: nextIndex,
        isRevealed: false,
        history: [...state.history, historyEntry],
        pendingMutations: [...state.pendingMutations, mutation],
        isComplete: nextIndex >= updatedQueue.length,
      };
    }

    case "UNDO": {
      if (state.history.length === 0) return state;

      const lastEntry = state.history[state.history.length - 1];
      const newHistory = state.history.slice(0, -1);

      const baseQueue = lastEntry.wasRequeued
        ? state.queue.slice(0, -1)
        : [...state.queue];
      const prevIndex = state.currentIndex - 1;
      baseQueue[prevIndex] = {
        ...lastEntry.card,
        progress: lastEntry.previousProgress,
      };

      const revertMutation: PendingMutation = {
        id: `${lastEntry.card.word.id}-undo-${Date.now()}-${Math.random()}`,
        userId: lastEntry.previousProgress.user_id,
        wordId: lastEntry.card.word.id,
        updates: {
          due_date: lastEntry.previousProgress.due_date,
          stability: lastEntry.previousProgress.stability,
          difficulty: lastEntry.previousProgress.difficulty,
          elapsed_days: lastEntry.previousProgress.elapsed_days,
          scheduled_days: lastEntry.previousProgress.scheduled_days,
          reps: lastEntry.previousProgress.reps,
          lapses: lastEntry.previousProgress.lapses,
          state: lastEntry.previousProgress.state,
          last_review: lastEntry.previousProgress.last_review,
          mastered_at: lastEntry.previousProgress.mastered_at ?? null,
        },
      };

      return {
        ...state,
        queue: baseQueue,
        currentIndex: prevIndex,
        isRevealed: false,
        history: newHistory,
        pendingMutations: [...state.pendingMutations, revertMutation],
        isComplete: false,
      };
    }

    case "MUTATION_SYNCED": {
      return {
        ...state,
        pendingMutations: state.pendingMutations.filter(
          (m) => m.id !== action.mutationId
        ),
      };
    }

    default:
      return state;
  }
}

type VocabularyWithProgressRow = VocabularyWord & {
  card_progress?: CardProgress[] | CardProgress | null;
};

function useReviewSessionInternal() {
  const [state, dispatch] = useReducer(reviewReducer, initialState);
  const supabaseRef = useRef(createClient());
  const syncingRef = useRef(false);
  const currentUserIdRef = useRef<string | null>(null);

  const fetchCards = useCallback(async (userId: string) => {
    dispatch({ type: "SET_LOADING", isLoading: true });
    const supabase = supabaseRef.current;

    const endOfToday = new Date();
    endOfToday.setHours(23, 59, 59, 999);
    const cutoffIso = endOfToday.toISOString();

    const { data, error } = await supabase
      .from("vocabulary")
      .select("*, card_progress(*)")
      .order("created_at", { ascending: false });

    if (error) {
      console.error("Failed to fetch cards:", error);
      dispatch({ type: "SET_QUEUE", queue: [] });
      return;
    }

    const newCards: ReviewCard[] = [];
    const dueCards: ReviewCard[] = [];

    for (const row of (data ?? []) as VocabularyWithProgressRow[]) {
      const { card_progress: rawProgress, ...word } = row;
      const existing = Array.isArray(rawProgress)
        ? rawProgress[0]
        : rawProgress;

      const progress: CardProgress =
        existing ?? createNewCardProgress(userId, word.id, word.created_at);

      // "Got it" = mastered forever: never show it to this user again
      if (progress.mastered_at) continue;

      if (progress.state === 0) {
        newCards.push({ word, progress });
      } else if (progress.due_date <= cutoffIso) {
        dueCards.push({ word, progress });
      }
    }

    dueCards.sort((a, b) =>
      a.progress.due_date.localeCompare(b.progress.due_date)
    );

    const queue = buildOptimalQueue(newCards, dueCards);
    dispatch({ type: "SET_QUEUE", queue });
  }, []);

  useEffect(() => {
    const supabase = supabaseRef.current;

    supabase.auth.getUser().then(({ data: { user } }) => {
      if (user) {
        currentUserIdRef.current = user.id;
        fetchCards(user.id);
      } else {
        dispatch({ type: "SET_LOADING", isLoading: false });
      }
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      const nextUserId = session?.user?.id ?? null;
      if (nextUserId !== currentUserIdRef.current) {
        currentUserIdRef.current = nextUserId;
        if (nextUserId) {
          fetchCards(nextUserId);
        } else {
          dispatch({ type: "RESET" });
        }
      }
    });

    return () => subscription.unsubscribe();
  }, [fetchCards]);

  // Background sync: upsert pending mutations to Supabase
  useEffect(() => {
    if (state.pendingMutations.length === 0 || syncingRef.current) return;

    syncingRef.current = true;
    const mutation = state.pendingMutations[0];
    const supabase = supabaseRef.current;

    supabase
      .from("card_progress")
      .upsert(
        {
          user_id: mutation.userId,
          word_id: mutation.wordId,
          ...mutation.updates,
        },
        { onConflict: "user_id,word_id" }
      )
      .then(({ error }) => {
        if (error) {
          console.error("Sync failed:", error);
          toast.error("Could not save your answer — this word may show up again");
        }
        dispatch({ type: "MUTATION_SYNCED", mutationId: mutation.id });
        syncingRef.current = false;
      });
  }, [state.pendingMutations]);

  // Actions
  const reveal = useCallback(() => {
    dispatch({ type: "REVEAL" });
  }, []);

  const toggleReveal = useCallback(() => {
    dispatch({ type: "TOGGLE_REVEAL" });
  }, []);

  const navigate = useCallback((direction: "next" | "prev") => {
    dispatch({ type: "NAVIGATE", direction });
  }, []);

  const addWords = useCallback((words: VocabularyWord[]) => {
    const userId = currentUserIdRef.current;
    if (!userId || words.length === 0) return;
    dispatch({ type: "ADD_WORDS", words, userId });
  }, []);

  const updateWord = useCallback((word: VocabularyWord) => {
    dispatch({ type: "UPDATE_WORD", word });
  }, []);

  const removeWord = useCallback((wordId: string) => {
    dispatch({ type: "REMOVE_WORD", wordId });
  }, []);

  // Binary grading:
  //   1 = Forgot → FSRS "Again" (comes back soon)
  //   4 = Got it → mastered forever (never shown to this user again; deleted
  //       from the shared pool by a DB trigger once every user has mastered it)
  const grade = useCallback(
    (rating: 1 | 4) => {
      const currentCard = state.queue[state.currentIndex];
      if (!currentCard) return;

      let newProgress: CardProgress;
      if (rating === 4) {
        const nowIso = new Date().toISOString();
        newProgress = {
          ...currentCard.progress,
          reps: currentCard.progress.reps + 1,
          last_review: nowIso,
          mastered_at: nowIso,
        };
      } else {
        const newCard = getNextStates(currentCard.progress)[1].card;
        newProgress = {
          ...currentCard.progress,
          ...progressFromCard(newCard),
          mastered_at: null,
        };
      }

      dispatch({ type: "GRADE", rating, newProgress });
    },
    [state.queue, state.currentIndex]
  );

  const undo = useCallback(() => {
    dispatch({ type: "UNDO" });
  }, []);

  const currentCard =
    state.currentIndex < state.queue.length
      ? state.queue[state.currentIndex]
      : null;

  return {
    ...state,
    currentCard,
    reveal,
    toggleReveal,
    navigate,
    addWords,
    updateWord,
    removeWord,
    grade,
    undo,
    totalCards: state.queue.length,
    reviewedCount: state.currentIndex,
    canUndo: state.history.length > 0,
  };
}

type ReviewSessionValue = ReturnType<typeof useReviewSessionInternal>;

const ReviewSessionContext = createContext<ReviewSessionValue | null>(null);

export function ReviewSessionProvider({ children }: { children: ReactNode }) {
  const value = useReviewSessionInternal();
  return createElement(ReviewSessionContext.Provider, { value }, children);
}

export function useReviewSession(): ReviewSessionValue {
  const ctx = useContext(ReviewSessionContext);
  if (!ctx) {
    throw new Error(
      "useReviewSession must be used within a ReviewSessionProvider"
    );
  }
  return ctx;
}
