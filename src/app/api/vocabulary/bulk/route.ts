import { NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";

export async function POST(request: Request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    const { words } = body as {
      words?: { swedish_word: string; english_meaning?: string }[];
    };

    if (!Array.isArray(words) || words.length === 0) {
      return NextResponse.json({ error: "Invalid array of words" }, { status: 400 });
    }

    const serviceClient = createServiceClient();
    
    // Format for bulk insert
    const vocabularyRows = words.map((w) => ({
      swedish_word: w.swedish_word,
      english_meaning: w.english_meaning || "",
      gender: null,
      grammar_forms: null,
      example_sv: null,
      example_en: null,
      added_by: user.id,
    }));

    const { data: insertedWords, error: insertError } = await serviceClient
      .from("vocabulary")
      .insert(vocabularyRows)
      .select(
        "id, swedish_word, english_meaning, gender, grammar_forms, example_sv, example_en, added_by, created_at"
      );

    if (insertError || !insertedWords) {
      console.error("Failed to bulk insert vocabulary:", insertError);
      return NextResponse.json({ error: "Failed to save vocabulary" }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      count: insertedWords.length,
      words: insertedWords,
    });
  } catch (error) {
    console.error("Bulk add error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
