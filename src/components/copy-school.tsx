"use client";
import { useEffect, useState } from "react";
import { supabaseBrowser } from "@/lib/supabase/client";
import { copyRich } from "@/lib/write/clipboard";
import { loadSchoolCopy } from "@/lib/write/school-copy";

/**
 * Copy all of a college's prompts and answers at once (see src/lib/write/school-copy.ts). For
 * everyone who can open the desk; what it did is said aloud too.
 */
export function CopySchool({ name, pieceIds, className = "" }: { name: string; pieceIds: string[]; className?: string }) {
  const [said, setSaid] = useState<"" | "busy" | "copied" | "failed">("");
  useEffect(() => {
    if (said !== "copied" && said !== "failed") return;
    const t = setTimeout(() => setSaid(""), 3000);
    return () => clearTimeout(t);
  }, [said]);
  if (!pieceIds.length) return null;
  const copy = async () => {
    setSaid("busy");
    setSaid((await copyRich(loadSchoolCopy(supabaseBrowser(), name, pieceIds))) ? "copied" : "failed");
  };
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <button
        type="button"
        className="btn px-2 py-0.5 text-xs"
        aria-label={`Copy all of ${name}'s prompts and answers`}
        title="Every prompt and answer for this college, in one go, to paste anywhere"
        disabled={said === "busy"}
        onClick={() => void copy()}
        data-testid="copy-school"
      >
        {said === "copied" ? "Copied" : said === "busy" ? "Copying…" : "Copy all"}
      </button>
      <span className="sr-only" role="status">
        {said === "copied"
          ? `All of ${name}'s prompts and answers are copied.`
          : said === "failed"
            ? `Couldn't copy ${name}'s pieces. Check your connection and try again.`
            : ""}
      </span>
      {said === "failed" && (
        <span className="text-xs text-danger" aria-hidden>
          Couldn&apos;t copy
        </span>
      )}
    </span>
  );
}
