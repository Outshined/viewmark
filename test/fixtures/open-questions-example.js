// A long note: brace marks, a closed table, comment fences, and the same ids
// again after the last heading. Thirteen fences follow that heading. The bytes
// between them are one newline, except two newlines between c3 and c6. Nothing
// follows the last closer.

const TRAILING_IDS = ["c2", "c3", "c6", "c19", "c11", "c16", "c8", "c7", "c5", "c1", "c4", "c9", "c10"];
const KEPT_IDS = ["c2", "c3", "c9", "c19", "c6", "c10"];

const LAST_HEADING = "## gemmage keeps trying to loot gemcleric's corpse";
const SKILLS_HEADING = "## skills, protections and potions over the night, at 04:50";
const TABLE_HEADER = "| Bot | Uses most | Has at 1% | Practice |";

function fence(id, body) {
  return `\`\`\`comment ${id}\n:: 0\n@2026-11-25T08:30:00.000Z qa\n${body}\n\`\`\`\n`;
}

function section(heading, body, id) {
  return `## ${heading}\n\n${body}\n\n${fence(id, "Kept.")}\n`;
}

function trailingGap(id, next) {
  if (id === "c3" && next === "c6") return "\n\n";
  return "\n";
}

function trailingFences() {
  let out = "";
  for (let i = 0; i < TRAILING_IDS.length; i += 1) {
    out += fence(TRAILING_IDS[i], "Note.");
    if (i + 1 < TRAILING_IDS.length) out += trailingGap(TRAILING_IDS[i], TRAILING_IDS[i + 1]);
  }
  return out;
}

const LAST_PROSE = [
  LAST_HEADING,
  "On 3071cea, 2026-11-25: gemmage called `get` on #21452, the corpse of Gemcleric, at Impy Way (605), New Ofcol, 14 times from 08:29:32 to 08:42:30; from 08:30:07 on each was answered \"Get failed: that corpse is not yours.\" Its reasoning at 08:30:30: \"the error 'that corpse is not yours' might mean I can only loot *my* corpse? No, that doesn't make sense for a game.\" At 08:41:20 and 08:42:19 its reasoning calls the corpse \"too heavy\", and it went back to it.",
  "",
  "A player told a corpse is not theirs leaves it. The sentence is ours (internal/screen/sentences/refusals_unready.go:490), for the server's `unsuitable` refusal with `why` `notYours`.",
  "",
  "1. The refusal says why, in the game's terms, draft for your approval: \"Get failed: that corpse belongs to another player, and only they may take from it.\"",
  "2. Leave it to the loop breaker (ticket 737v6xx9).",
  "",
  "Done as 60c8192 (ticket 93njwxpc, pending review): a player's corpse reads the accepted sentence; a mob's corpse, refused `notYours` in its first two minutes to one outside the group that started its fight, keeps \"Get failed: that corpse is not yours.\"",
  "",
].join("\n");

function openQuestionsExample() {
  return [
    "# Open Questions\n\n",
    section("Rename \"screen\"", "The label is {c2}screen{/c2} and {c4}also{/c4}.", "c2"),
    section("Split objects", "A {c3}split{/c3}.", "c3"),
    section("gemwarrior crawls", "It crawls.", "c9"),
    section("gemmage attacked a drunk", "It did.", "c19"),
    section("Say so early", "Say the reason.", "c6"),
    section("Gemma bots attack", "They do.", "c10"),
    `${SKILLS_HEADING}\n\nCounted from each journal since the 20:49 and 21:03 starts.\n\n`,
    `${TABLE_HEADER}\n| --- | --- | --- | --- |\n| gemmage | one | two | three |\n\n`,
    "## Say so\n\nSay it in the game's terms.\n\n",
    `${fence("c4", "Middle.")}\n`,
    LAST_PROSE,
    trailingFences(),
  ].join("");
}

export {
  KEPT_IDS,
  LAST_HEADING,
  LAST_PROSE,
  SKILLS_HEADING,
  TABLE_HEADER,
  TRAILING_IDS,
  openQuestionsExample,
};
