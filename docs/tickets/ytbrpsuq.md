title: A comment whose range ends at a line start breaks that line's list item or heading
state: pending review
type: bug
priority: medium
parent:
depends:
reporter: claude
created: 2026-12-08T14:28:00.022Z

A comment's hidden tags, such as `{c1}` and `{/c1}`, can change how the line next to them is drawn.

## What happens

`addComment` in `src/doc.js` moves a range's end that falls inside a list, task, heading, or quote marker back to the start of that line (`prefixBounds`). The closing tag then lands in front of the marker, and the line stops being its own block.

- `- a\n- b\n- c\n` with a comment from `b` to the start of `- c` (or into `- `) stores `- {c1}b\n{/c1}- c`. `- c` is then drawn as part of item `b`.
- A comment that starts or ends on an empty line puts a tag on that line, so the line is no longer blank. `# T\n\npara\n` with a comment from the empty line into `para` stores `# T\n{c1}\npara...`, and the gap under the heading disappears.
- A tag at the start of a heading line (`{c1}# T`) turns the heading into a paragraph. A tag after a setext underline or a thematic break (`---{c1}`) does the same to that line.

`viewmark comment add` reaches this with any range that ends at a line start. The page's Add comment button uses the same function, so a selection dragged onto the start of the next line can too.

## Fix

A comment only highlights text, so its range can shrink inward. The opening tag moves forward and the closing tag moves back until neither sits on an empty line, inside or at the start of a list, task, heading, or quote marker, or on a thematic break or setext underline line. A range that is empty after shrinking is refused, as an empty range is today. As a last check, the block classes `plan` draws for the document with the tags must equal those without them, or the comment is refused with a reason.

Check `moveCommentMarker`, which moves one tag when a person drags a comment handle (R105), against the same places.

## Acceptance

- `comment add` with each range above stores tags that leave every block drawn as before, or refuses with a reason.
- The page's Add comment button follows the same rule.
- A dragged comment handle cannot put a tag in those places.
- Unit tests check each case above, and `node --test` passes.

## Result

`prefixBounds` is gone. `addComment` now shrinks the range inward before it writes the tags. The opening tag moves forward and the closing tag moves back until neither sits:

- on an empty line, a line that is only a marker, a thematic break, or a setext underline
- at or inside a list, task, heading, or quote marker, or in a heading's closing hashes
- after a line's last non-space character (opening tag) or before its first one after the marker (closing tag). A tag there highlights nothing on that line, and this also keeps tags off the start of a fence opener or a table row.

A range with nothing left is refused with no reason, like an empty range. Then the final check compares the kind and classes of every block `plan(doc, -1)` draws with the tags and without them. If they differ, `addComment` returns null and `commentRangeReason` gives `changes how a block is drawn`, so the hub's 409 names it for both `comment add` and the page's `comment.add` op. The page's Add comment button calls `addComment`, so it hides for the same ranges.

- `- a\n- b\n- c\n` from `b` to the start of `- c`, into `- `, or just past it now stores `- {c1}b{/c1}\n- c`.
- `# T\n\npara\n` from the empty line into `para` stores `# T\n\n{c1}pa{/c1}ra`. The blank line stays.
- A range from a heading line's start or hashes stores `# {c1}T{/c1}`. A range that ends there stops at the end of the line above.
- A range from a `---` or `===` underline or a `***` break starts on the next line with text. A range that ends there stops at the end of the line above.

`moveCommentMarker`, and so `commentDragPreview`, place a dragged tag by the same rule. Dropping the end handle on the start of `- c` puts it after `b`, and dropping the start handle on `# ` puts it after the marker. The move is refused if the drawn blocks with the moved tags differ from those without this comment's tags. A tag that would stay where it is writes nothing.

A tag anywhere on a line that is only a picture, or on an alert's `[!NOTE]` line, changes how it is drawn, so the shrink steps over those lines as it does an empty line (question 2). That includes a list item, heading, or quote line that holds only a picture. A range that only passes over them keeps them inside. A range that is only a picture line has nothing left and is refused. A stray delimiter row such as `|---|---|` with no header row is still refused by the final check, with the reason.

The plan output is cached for the last four documents, so the button and a handle drag do not redraw the same text twice. On the 137 KB test plan, a new range costs one extra `plan` pass, about 20 ms.

Tests: `test/comment-marks.test.js` covers each case above, the empty and refused ranges, and handle drags. `T-comment-add` in the CLI tests checks the list case and the refusal reason through the hub. Five older expectations stored a closing tag at the start of the next line: three in `test/comment.test.js`, and the `one\ntwo` case in the CLI and hub tests. They now expect the tag at the end of the line above. The fix was branched from an old commit, so it was replayed onto `master`. There `node --test` passes 913 of 913. The comment browser tests (`comments`, `comment-handles`, `comment-drag`, `add-comment-glyph`) pass in Firefox.

AGENTS.md, the README, and `viewmark help comment` say that `comment add` may store a smaller range, where the tags never sit, that a range with nothing left is 409, and that a range whose tags would still change a block is 409 with `changes how a block is drawn`.

## Questions

The fix replayed onto `master` passes `node --test`, 912 of 912. It is not merged. These two choices go beyond what the ticket asked for, so they wait on you. Answer under each question, or write "as recommended". Either way, I'll also make AGENTS.md, the README, and `viewmark help comment` say that `comment add` may store a smaller range than it was given and may refuse with `changes how a block is drawn`.

**1. Should the trim apply at the edge of every line?** The fix moves a closing tag off the start of any line, and an opening tag off the end of any line, because a tag there highlights nothing on that line. The ticket's own list case needs this: without it, a comment over `b` and the start of `- c` stores `- {c1}b` and `- {/c1}c`, which still puts a tag inside item `c`. For a plain paragraph, only the line break leaves the highlight: `{c1}one` + line break + `{/c1}two` becomes `{c1}one{/c1}` + line break + `two`. Five older test expectations changed, two of which tested the bug itself.
- A: Every line, as built.
- B: Only where a tag would break a list, heading, quote, or rule line. A paragraph line keeps a closing tag at its start.
- Recommended: A.

Answer: A, as recommended.

**2. What happens to a range that starts or ends on a line with only a picture, or on a `> [!NOTE]` alert line?** Any tag on those lines changes how they are drawn. A range that only passes over them is stored either way.
- A: The range shrinks past that line to the nearest line with text, the way it shrinks past an empty line. A range that is only a picture line is still refused, since a picture takes a pin comment.
- B: The comment is refused with 409 and `changes how a block is drawn`, and the page hides Add comment for that highlight, as built.
- Recommended: A.

Answer: A, as recommended.
