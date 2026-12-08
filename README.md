This was a quick weekend vibe-coding run with Grok.  I tend to run multiple agents, or agents on long runs while I'm not there.  Rather than having to scroll back and figure out what happened, I have them report status and open questions in docs.  Often this is just markdown, but why not have some fun with it?
I really like the way Obsidian edits markdown, and nothing else seems to do that.  So I had Grok (after I beat the idea of having to pixel-fsck to find characters on the screen) to build a view that renders markdown and lets you edit it, then split it into a  backend API.
Having a task list, basically tickets, helps keep track of TODOs and stuff, useful on projects that last longer than a day.

I suppose a custom ticket thing for coding AIs is the 2020's version of a Pet Rock, as the 90's version was a personal home page, right?  In my defense, I've put less time into this than I did a home page in the 90s.  ;-P

Put here in case anyone else finds it useful.

Disclaimer: This is 100% Grok coded,  I've sent it off to find various bugs and asked it to do things, but I've never opened a single source file or looked at any of it.  It seems to do what I asked, so am happy.

# Viewmark

Viewmark is specifically designed for interacting with agents across multiple projects. One hub holds the open documents. Each project is its own directory of markdown, registered by name. An agent uses the CLI to list, show, edit, comment, and file tickets. The browser shows those same documents to a person. Both see the same bytes.

The markdown is the dialect used by GitHub, GitLab, and Obsidian. A fenced block tagged `mermaid` is drawn as a diagram. An `svg` fence is drawn as an image. Any other info string is source. HTML in the document is stored as text and is not rendered.

In the age of vibe coding, Viewmark is like a Pet Rock. This is my Pet Rock, and I'm quite pleased with it.

AGENTS.md is the contract for a program that edits documents through the CLI, or that changes this source.

## Run

Viewmark needs Node. It has no packages to install.

From this directory:

```
node cli.js serve
```

The hub listens on `127.0.0.1:8765`. Its state directory defaults to `state` beside `cli.js`. To keep state somewhere else, pass that directory:

```
node cli.js serve /path/to/state
```

`--port` changes the port. `viewmark help` prints the commands and the exit codes. It does not need a running hub.

Open `http://127.0.0.1:8765/` and enter a name. That name is the label stored on edits, comments, and tickets. It is not an account, and it is not a password.

## Repos

A repo is a directory of `.md` and `.markdown` files. Register it once:

```
viewmark --user ada repo register --name notes --description "Lab notes" --path /home/ada/notes
```

When that directory is empty, registration copies `welcome.md` and `tickets/seedmark.md` into it.

The Viewmark source tree cannot be registered as a repo.

## The page

The left side lists the files in the selected repo and the tickets for that repo. The center is the open document. A mermaid diagram is drawn while the caret is outside the fence. Click the diagram, or move into it, and the fence becomes source again. An svg fence is drawn as an image while the caret is outside it. Click the image, or move into the fence, and the source is shown. Any other fence stays source. The opener, including its info string, edits as ordinary text with vim keys off and with vim keys on.

A pointer over a picture, a mermaid diagram, or an svg fence shows that drawing's comment pin and a Show full size button. The button is a magnifying glass. Zoom opens fitted to the window. Double-click toggles that fit and the drawing's own size. Scrolling zooms the picture in and out, and dragging pans it. The close glyph stays at the upper right. Escape or the close glyph closes the zoom and leaves the caret where it was.

Tickets are files under `tickets/` in the repo. The page can create one, edit its fields, and open it like any other document.

The page menu is the glyph button at the top right of the window. Vim keys and the theme are in that menu. The themes are Original, Wood cut, and Stained glass. The browser stores the theme as `viewmark.theme`. Original is the style used until another theme is checked.

## Vim keys

The page menu item Vim keys is off until it is checked. The browser remembers the choice for every document it opens, and stores it as `viewmark.vim`. The hub does not store it. A status beside the document menu shows `N` for normal, `I` for insert, `V` for character visual, and `VL` for line visual. A count or an operator that is still waiting shows there instead of the letter. Normal and both visual modes draw a block caret. Insert keeps the thin caret.

Escape, or Ctrl-[, leaves insert or visual and returns to normal. `i` inserts at the caret, `a` after the next character, `I` at the first non-blank of the vim line, `A` at the end of that line, and `gI` at the first column. `o` opens a line below and `O` a line above, then insert. In visual, `o` and `O` swap the ends of the highlight. `v` and `V` enter or leave those two visual modes, and each switches to the other. In insert, Ctrl-W or Command-W deletes the word before the caret, Ctrl-U deletes back to the start of the source line, Ctrl-T adds a leading tab, Ctrl-D removes one, and Ctrl-O runs one normal command and then returns to insert. Arrow keys in insert move and stay in insert. In the other modes that W chord is taken and does not change the text, so it does not close the browser tab.

A vim line in the formatted view is a rendered block. `j` and `k` move by that block, not by a source line and not by a wrapped row. A code fence is the exception: inside it, `j` and `k` move one line of code, and `V` selects lines of code, as in stock vim (g92jk6em). A paragraph is one line when it wraps, and a single newline inside it stays on that line. The blank between paragraphs is not a line, so `j` does not land there. `gj` and `gk` move by display row. `g0`, `g^`, and `g$` are that row's start, first non-blank, and end. In the raw view a vim line is one source line, and those `g` motions are `j`, `k`, `0`, `^`, and `$`. `w` can leave the line. `dw` and `cw` stop at the end of it. A linewise delete in the formatted view also takes the blank under the block. A linewise change leaves that blank and opens one empty line. `j` does not step onto the empty row after a final newline. `k` from that row returns to the last block.

Comment markers are skipped. The caret does not sit inside them. The spaces or the backslash of a hard break are characters on the line, as in stock vim. `r` and `~` change ordinary text on the vim line. A count that would include a line break or a comment marker changes nothing. Deleting one side of a comment keeps the comment on the text that remains. Deleting both sides takes the comment with the text.

`gc` comments the highlight. In visual or visual line, `gc` on a highlight that is not already a comment adds one and opens an empty note. The mode stays visual or visual line until Ctrl-Enter or Command-Enter saves the note and returns to normal. A refused range, such as a highlight that is only a list marker, writes nothing and leaves the highlight. `gc` with the caret on an existing comment makes that thread current, and visual or visual line `gc` does the same when the highlight is already inside that comment. Then `r` replies, `R` resolves or reopens for the author of the first note, `X` deletes for that author, `Y` copies the link, and `i` opens the earliest note this session authored. Escape deselects the thread, discards an unsaved reply or revision, and normal navigation resumes. Normal `gc` off a comment does nothing. `c` is still change. In visual line, `R` still changes the highlighted lines. While a thread is current, `R` resolves or reopens for the first note's author instead. Elsewhere `R` is not replace mode. In visual or visual line, `gs` opens a suggestion for the highlight, as the Suggest button does. `gs` elsewhere does nothing.

`y` and `p` use one unnamed register, which is not the clipboard. `"` does not select another register. `p` puts after the caret and `P` before it. A linewise register opens its own line. `]p` and `[p` put that line and then reindent it, as one edit. Ctrl-C copies a visual selection to the clipboard and stays visual. Ctrl-X cuts it and returns to normal. Ctrl-V pastes the clipboard. That paste works in normal, in visual, and in insert. There is no visual-block mode. `u` undoes in normal, and Ctrl-R redoes. Ctrl-Z undoes as well, including in visual, and Ctrl-Y and Ctrl-Shift-Z redo. In normal, `U` changes nothing. In visual, `u` and `U` change case. `.` in normal repeats the last change at the caret, and a count typed before `.` replaces the count stored on that change. There are no macros and no marks. Ctrl-A selects the whole file as a line visual selection.

Search text is literal. `/` and `?` remember earlier patterns for the life of the page. That history is page memory. It is not stored in the document and it is not sent to the hub. Up-arrow recalls the previous pattern. Down-arrow walks back to the draft. Matches are painted while the pattern is typed and after Enter. `:noh` clears that paint and leaves the pattern, so `n` still repeats. `/` searches forward and `?` backward. Enter runs the line and Escape closes it. `n` and `N` repeat the search. `*` and `#` search the word under the caret as a whole word, and `g*` and `g#` search it without that limit. `gn` and `gN` select the next or previous hit. A search wraps once. No hit leaves the caret where it is.

`w`, `b`, `e`, and `ge` move by a word. A word is a run of letters, digits, and underscores, or a run of other characters that are not spaces. An operator on those motions, and a word object, use that word, so `cw` on `word.` leaves the period and `cw` on the `f` of `(foo)` leaves the parentheses. Markdown syntax is its own word, so `cw` on the `f` of `**foo**` leaves the trailing `**`. A mark inside code stays text. `W`, `B`, `E`, and `gE` run until whitespace, so punctuation stays on that motion. Counts are typed before the command and stop at 10000. The digit `0` starts a count only after another digit. Alone, `0` is the first column.

Motions are `h` `l` `j` `k` and the arrow keys, `0` `^` `$` `|`, `gg` and `G` with a count for a vim line, `w` `b` `e` `ge`, `f` `F` `t` `T` then `;` and `,`, `%` on brackets, `{` and `}` by block, and `H` `M` `L` for the top, middle, and bottom of the rows on screen. `+`, `-`, and Enter move by line and land on the first non-blank. `_` does that on the counted line, where 1 is the current line. Ctrl-F and Ctrl-B move by the rows on screen, and Ctrl-D and Ctrl-U move by half of them. `zz`, `zt`, and `zb` put the caret's line at the center, the top, or the bottom. `z.`, `z-`, and `z` followed by Enter do that and also move to the first non-blank. Ctrl-N and Ctrl-P are `j` and `k`. Home is `0`, End is `$`, Page Up is Ctrl-B, and Page Down is Ctrl-F. Space is `l` and Shift-Space is `w`. Backspace is `h` and Shift-Backspace is `b`. Delete is `x`.

Operators are `d`, `c`, `y`, `>`, `<`, `=`, `gu`, `gU`, and `g~`. Doubled, they act on the vim line, and a count is that many lines. `D` and `C` run through the end of the line. `x` and `X` delete characters and stay on the source line, stopping before its newline. `s` deletes those characters and enters insert. In visual, `s` changes the highlight. `S` changes whole vim lines and enters insert. In visual line, `R` and `S` change the highlighted lines. While a thread is current, `R` resolves or reopens for the first note's author instead. Elsewhere `R` is not replace mode. `Y` yanks the line. `J` joins with a space and `gJ` joins without one. `r` replaces the following characters with the next key, and Enter as that key writes one line break for the whole count. `~` toggles case. `>` and `<` are a list indent, not a shift of spaces. `>` writes one leading tab, and an ordered item that starts a new level is numbered 1. On a line that is not a list item, `>` writes a tab at the start and `<` removes one leading tab. `=` changes a list item to one level under the item above, or to the top level when there is no item above, and it leaves any other line as it is. On a list item, `<<` lands on the item text. Tab and Shift-Tab in normal and visual are `>` and `<`. In insert, Tab is the ordinary list indent, and Shift-Tab inserts a tab character.

In visual and visual line, the tilde key toggles the case of the whole highlight and returns to normal. `r` replaces each character of the highlight, and Enter replaces the highlight with one line break. `D` deletes the highlight and `C` changes it. `J` joins the highlighted lines with a space and `gJ` joins them without one. One highlighted line still joins with the next line. When there is no following line, the join writes nothing and leaves the highlight. `p` and `P` replace the highlight with the register. An empty register writes nothing and leaves the highlight. A backward motion in character visual keeps the glyph the selection started on. With the caret on the last letter of a word, `v` then `b` highlights the whole word.

Text objects follow an operator, or they extend a visual selection. They are a word (`iw`, `aw`), an inline code span (inner or around a backtick), a single or double quote that closes on the source line, a link label (`i[` and `a[`, or the same with `]`), and a block (`ip`, `ap`). `aw` takes the spaces after the word, or the spaces before it when none follow. `ip` stops before the block's own newline. `ap` also takes the blank lines after the block, or the blank lines before it when nothing follows.

`:` opens a command line in normal. In visual it returns to normal and writes nothing. The names are `delete` (`d`), `join` (`j`), `yank` (`y`), `undo` (`u`), `redo` (`red`), and `substitute` (`s`). A shorter name works when it is a prefix of that word and at least as long as the short form. `%d` clears the document and yanks it as a line. Without `%`, delete, yank, and substitute use the source line, and join joins the way `J` does. `:s/old/new/` replaces the first literal `old` on that span. A final `g` replaces every match. `%s/old/new/g` covers the whole document. A slash inside a field is written `\/`. Any other range is refused, and an unknown command changes nothing. `:set nu` and `:set number` show the vim line number. `:set nonu` and `:set nonumber` hide it. `:` plus a number moves to that line, the same place as that count on `G`. A change that starts or ends inside a fence or a table writes nothing. A deletion that holds each fence or table it meets is one edit. Any other change that meets a fence and also meets text outside it writes nothing. A change that holds a whole table is one edit.

A vim edit is still an edit. A span another person holds is refused, the text stays, and that person's name flashes on the span.

## The CLI

Document commands require `--user` and `--repo`. Add `--json` when a program will read the result. There is no default user name.

```
viewmark --user ada --repo notes list
viewmark --user ada --repo notes show welcome.md
printf 'Hello\n' | viewmark --user ada --repo notes create welcome.md
printf '%s\n' '@@' '-Hello' '+Hi' | viewmark --user ada --repo notes edit welcome.md
viewmark --user ada --repo notes directory create notes/drafts
viewmark --user ada --repo notes directory delete notes/drafts
viewmark --user ada --repo notes rename welcome.md hello.md
```

`show` prints the document on stdout and `rev N` on stderr. `create` reads the body from stdin when stdin is not a terminal. Pass `--file` to read a file instead. A path without a markdown suffix is stored with `.md` added. On create, each segment except that suffix is stored in lowercase, with other characters turned into dashes, and stdout is that stored path. A directory already stored under another spelling of that segment is the one used. A file name already stored, including a spelling that normalizes to it, is stored as the first free name from the plain stem through `stem-99`, and stdout is that path. When every one of those names is taken, create is 409 and writes nothing. `directory create` prints the stored directory path and adds no markdown suffix. `directory delete` removes that directory only when it holds no documents. `rename <path> <name>` keeps the parent and changes the last segment. The name is one segment and uses the same spelling as create. A taken name is refused, and a document does not gain a later stem. `edit` reads a unified diff on stdin. `--start` and `--end` together limit the slice. The old lines must occur once inside that slice. A context mismatch changes nothing.

You send the text of one comment note. The hub writes the note id and the author line.

```
viewmark --user ada --repo notes comment list welcome.md
printf 'A correction.\n' | viewmark --user ada --repo notes comment reply welcome.md THREAD
```

`comment edit` addresses one note by id and requires `--expect`, the note text after the poster line. `comment add` requires `--expect` equal to the bytes at the range. The hub may store a smaller range: a comment's tags never sit where they would change how a line is drawn, such as on an empty line or a picture line or inside a list or heading marker, so the range shrinks inward past those places. A range whose tags would still change a line is refused with 409. A reply does not take `--rev`. `comment resolve`, `comment open`, and `comment delete` act on one thread. `--rev` on those is rejected. A reply on a ticket stores the note, the author, and the time. `ticket set` writes a field of the current body. Later field writes win. `--rev` on those writes is rejected.

An agent posts a suggested change for a person to review with `comment suggest`, over the range it means to rewrite, with `--start`, `--end`, and `--expect` as `comment add` takes them and the suggested text on stdin. The person accepts or rejects it on its card in the page, or with `comment accept` and `comment reject`. Anyone may accept or reject.

```
printf 'Hi\n' | viewmark --user ada --repo notes comment suggest welcome.md --start 1:0 --end 1:5 --expect Hello --note "Shorter."
viewmark --user bo --repo notes comment accept welcome.md c1
```

Tickets use the same repo:

```
printf 'The door sticks.\n' | viewmark --user ada --repo notes ticket create --title "Map the door"
viewmark --user ada --repo notes ticket list
```

`ticket list` hides closed tickets unless you pass `--closed`. `ticket show ID` prints the body. `viewmark help ticket` and `viewmark help comment` describe the remaining flags.

## Tests

From the repository root:

```
node --test
```
