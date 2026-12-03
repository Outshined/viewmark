title: The edited line shows every stored character, and Backspace deletes one
state: pending review
type: task
priority: medium
parent:
depends:
reporter: claude
created: 2026-12-03T19:10:40.702Z

The line being edited shows every character stored on it, and each Backspace deletes one character. Rewrite the rules in `editing.md` and the plan to say so, then change the code and the tests to match the rules.

## Owner decisions, 2026-12-03

- The block holding the caret shows every stored character on its lines. Hard-break markers (two trailing spaces or a backslash), trailing spaces, and the `>` on the later lines of a quoted paragraph are drawn there. This reverses R1 and D17.
- Each Backspace deletes one character, and each Delete one character. No rule deletes a hidden character along with a visible one. R33, R42, D15, D34, and D35 go.
- The gap between paragraphs follows Obsidian. Each source line of the block being edited is drawn as a line, and the caret can stand on an empty line. Backspace at the start of a line removes the one newline before it. So each newline Enter wrote takes one Backspace.
- List, task, and quote markers stay drawn in the gutter (R6). Backspace right after one still removes the whole marker (R32).
- Enter writes one newline, as in Obsidian, so one Backspace takes back one Enter. Two Enters start a new paragraph. This reverses D1 and changes R19, R22, R23, and R24.

## Acceptance

- `editing.md` and the plan state the rules above. Every rule and cell that relied on hidden characters is rewritten or removed, and the ticket lists each one.
- The code follows the rules. `node --test` passes, and the browser tests and cells for the changed rules pass in Firefox.

## Result

### Rules

- `editing.md` and the plan state the owner decisions above. Rules rewritten in the plan: R1, R3, R7, R11, R18, R19, R23, R24, R30, R31, R33, R40, R42, R74, R113, D1, D2, D15, D16, D17, D34, D35. `editing.md` was changed where it states R1, R3, R7, R11, R18, R22, R23, R24, R30, R31, R33, R40, R42, R74, R80, R99, and R113.
- Retired: D1 (Enter writes one newline), D15 and D35 (Delete took a hidden character with a visible one), D16 (a line of spaces had one stop), D17 (trailing spaces drawn at one x), D34 (Backspace took back an Enter's two newlines). R33 and R42 now delete one character.
- R1: only the block holding the caret is raw, and it draws every stored character and each source line as a line of its own. Rendered blocks keep hiding hard-break markers and drawing a soft newline as a space (the lock-span contract now says that this is the rendered display).
- R7: every blank line is a stop for the caret, ↑, ↓, ←, →, and a click. While the caret is elsewhere, a blank between blocks is padding. A line of only spaces is drawn empty while the caret is elsewhere, so a click, ↑, or ↓ onto it lands at its start.
- R11: a character typed on an empty line writes only that character. Directly under a paragraph, an item, or a quote it continues that block, so while the caret is on that line the page draws it as that block's last line. At the start of a block directly under a paragraph line, the paragraph drops its pad for the same reason (R99).
- Cells rewritten: BG.bl-p, BG.fc-fc, BG.fc-p, BG.hr-p, BG.im-p, BG.mm-p, BG.p-bl2, BG.p-bl3, BG.p-eof2, BG.rep.1, BG.tb-tb, BG.ws.1, BG.ws.2, BG.ws.3, BG.ws.4, BS.hb.1, BS.hb.2, BS.p.3, BS.pad.1, BS.pad.2, BS.pad.3, BS.pad.4, CR.1b, CR.2, CR.3, CR.6, DL.hb.1, DL.hb.2, DL.p.3, DL.pad.1, DL.pad.2, EB.hb.1, EB.li.1, EB.li.2, EB.mk.1, EB.nl.1, EB.ol.1, EB.ol.2, EB.p.1, EB.p.2, EB.p.3, EB.p.4, EB.p.5, EB.p.6, EB.p.7, EB.q.1, EB.qc.1, EB.ql.1, EB.sp.1, EF.1, EF.10, EF.12, EF.16, EF.2, EF.3, EF.4, EF.8, EF.9, EN.cm.1, EN.fc.6, EN.h.3, EN.hb.1, EN.hr.3, EN.ii.1, EN.li.10, EN.li.8, EN.lk.1, EN.mk.1, EN.ol.5, EN.p.1, EN.p.2, EN.p.3, EN.p.5, EN.p.6, EN.q.4, EN.sel.1, EN.sp.1, EN.sp.3, EN.tk.4, MV.av.1, MV.av.2, MV.hb.1, MV.he.4, MV.he.5, MV.he.6, MV.he.9, MV.pad.1, MV.pad.2, MV.pad.3, MV.pad.4, MV.qc.1, MV.sh.3, SX.11, WK.2, WK.3, WK.6.

### Code

- `src/doc.js`: Enter writes one newline; Backspace and Delete delete one character; the raw block is the caret's whole block and draws every character; every blank is a stop for ↑ and ↓. `holdCaretLine` draws the caret's empty line under a paragraph, item, or quote as that block's last line. `markCaretUnder` drops a paragraph's pad while the caret starts the block under it. A paragraph that a line of only spaces splits into blocks keeps one pad, under its last block (lock case 30).
- `src/editor.js`: the page draws the held caret line, a press on a line of spaces drawn empty lands at its start, a press on the 2 px pad above a blank's edge is the blank and a press below the edge is the line under it (R80), and a press below the text uses Firefox's whole-pixel coordinates. The list-continuation and hard-break caret workarounds were removed.
- `src/vim.js`: hard-break spaces and backslashes are characters (R113); j and k keep stepping over a blank as stock vim does (R112).
- `browser/run.js`: the ↑ and ↓ routes step until the caret reaches the cell's line, since a blank between is now a stop.

### Tests

- `node --test`: 902 of 902 pass.
- Browser tests rewritten for the rules: `paragraph-gap`, `gap-caret`, `undrawn-caret`, `insert-undo`, `tab-caret`, `vim-join-backspace`, `vim-repeat`, `path-strip`, `ticket-grow`, and the vim-accept files 05, 06, 08, 13, and 14.
- The whole browser suite in Firefox: 1973 tests, 1806 pass, 66 fail (a cell's routes count as tests of their own), 101 skipped. Every failure also fails at the last commit, except the click on a line of only a space, whose test now expects the drawn space (R80) and passes. Every cell for a changed rule passes.

### Faults found that the last commit already had

- Cells: `BG.fb-fb`, `BS.li.5`, `BS.tk.2`, `EN.im.1`, `EN.li.5`, and `EN.tk.4` (where a click lands), `MV.av.8` to `MV.av.10`, and `TB.bl.1`.
- Files: `fence-comments` (9), `image-doc-names` (5), `ticket-menu` (4), `ticket-links` (3), `firefox-paste` (3), `ticket-cross-repo` (2), `list-marker` (2), and one each in `tables`, `pin-cards`, `image-plan`, `drawer-fit`, `construct-walk` (↓ skips the `}` line in a fence), and `cell-picture-click`.
- Vim: `VM.3`, `VK.15`, `VN.24`, `VI.8` (the model counts `3o` twice), `VT.7`, visual `gc` in `22-comment`, j over a blank in `vim.browser`, and ↓ and ↑ around a heading in `undrawn-caret`.
- A race: Escape pressed right after typed letters, before the hub has answered the last one, steps left from the text the page had before that letter, and the hub's answer then puts the caret after the letter. `vim-escape` and the insert case of `vim-repeat` fail on it about as often at the last commit as on this branch.
