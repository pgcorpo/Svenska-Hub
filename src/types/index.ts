// ============================================================
// Svenska Hub — Shared TypeScript Types
// ============================================================

import type { State } from "ts-fsrs";

// --- Database Row Types ---

export interface Profile {
  user_id: string;
  display_name: string;
  daily_new_limit: number;
  daily_review_limit: number;
  created_at: string;
}

export interface VocabularyWord {
  id: string;
  swedish_word: string;
  english_meaning: string;
  gender: "en" | "ett" | "n/a" | null;
  grammar_forms: GrammarForms | null;
  example_sv: string | null;
  example_en: string | null;
  added_by: string | null;
  created_at: string;
}

export interface GrammarForms {
  definite_singular?: string;
  indefinite_plural?: string;
}

export interface CardProgress {
  id: string;
  user_id: string;
  word_id: string;
  due_date: string;
  stability: number;
  difficulty: number;
  elapsed_days: number;
  scheduled_days: number;
  reps: number;
  lapses: number;
  state: State;
  last_review: string | null;
  /** Set when this user marked the word "Got it" — it is never shown to them again. */
  mastered_at: string | null;
  created_at: string;
}


// --- Joined types for the review screen ---

export interface ReviewCard {
  progress: CardProgress;
  word: VocabularyWord;
}

// --- Gemini ingest response ---

export interface GeminiIngestResult {
  swedish_word: string;
  english_meaning: string;
  gender: "en" | "ett" | "n/a";
  grammar_forms: GrammarForms;
  example_sv: string;
  example_en: string;
}

// --- Ingest API request ---

export interface IngestRequest {
  raw_text: string;
  model?: string;
}

// --- Review session state ---

export interface ReviewSessionState {
  queue: ReviewCard[];
  currentIndex: number;
  isRevealed: boolean;
  history: HistoryEntry[];
  pendingMutations: PendingMutation[];
  isComplete: boolean;
  isLoading: boolean;
}

export interface HistoryEntry {
  card: ReviewCard;
  previousProgress: CardProgress;
  wasRequeued?: boolean;
}

export interface PendingMutation {
  id: string;
  userId: string;
  wordId: string;
  updates: Partial<CardProgress>;
}

// --- Review session actions ---

export type ReviewAction =
  | { type: "SET_QUEUE"; queue: ReviewCard[] }
  | { type: "REVEAL" }
  | { type: "TOGGLE_REVEAL" }
  | { type: "NAVIGATE"; direction: "next" | "prev" }
  | { type: "GRADE"; rating: 1 | 4; newProgress: CardProgress }
  | { type: "ADD_WORDS"; words: VocabularyWord[]; userId: string }
  | { type: "UPDATE_WORD"; word: VocabularyWord }
  | { type: "REMOVE_WORD"; wordId: string }
  | { type: "UNDO" }
  | { type: "MUTATION_SYNCED"; mutationId: string }
  | { type: "SET_LOADING"; isLoading: boolean }
  | { type: "RESET" };
