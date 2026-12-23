# Documentation style

This page sets the wording rules for the steward documentation. The rules are based
on ASD-STE100 Simplified Technical English, Issue 9. They are the normal case. Relax a
rule when it makes the text stiff or less clear.

## Scope

The rules apply to `README.md`, `docs/` and `src/modules/<id>/guide/`. They do not
apply to:

- UI strings and code comments.
- Finished records: `docs/analysis/PLAN.md`, `docs/analysis/P5_PLAN.md` and
  `docs/superpowers/mining/`.
- Quotations and dated decisions inside a current document.

When you change a document, apply the rules to the text that you write or change. Do
not reword other text.

## Rules we apply

| Topic | Rule |
|---|---|
| Sentence length | At most 20 words in an instruction, 25 in a description. |
| Paragraph | One topic, at most 6 sentences. |
| Steps | One instruction per sentence, in the imperative. Join two actions only when the reader does them at the same time. |
| Condition | Put the condition before the instruction. |
| Voice | Active. Name the actor: steward, the module, the client, the server, you. |
| Verb forms | Simple present, past or future, imperative, infinitive. |
| -ing words | Only in technical nouns and labels, not as a loose clause at the end of a sentence. |
| Words | One word for one meaning. Use the [terms](#terms) below and no synonyms for variety. |
| Noun groups | At most 3 nouns. Break a longer group with "of", "for" or a hyphen. |
| Complete sentences | Keep articles, subjects and "that". Use no contractions. |
| Lists | Use a vertical list for three or more conditions or cases. |
| Punctuation | No semicolon in prose. Write two sentences. |
| Verbs | Prefer one plain verb, such as "start", "stop" or "remove", to a figurative or phrasal verb. |
| Warnings | Give the command or the condition first, then the result. |
| Links between sentences | After a split, repeat the noun or use "then", "but" or "because". The reason must stay clear. |

Examples:

| Topic | Before | After |
|---|---|---|
| Sentence length | The module reads the stock, which can take a moment on a large island, and then compares it with the limit you set and orders the difference. | The module reads the stock. This can take a moment on a large island. The module then compares the stock with your limit and orders the difference. |
| Condition first | Click **Save** if you changed a setting. | If you changed a setting, click **Save**. |
| Active voice | The file is written by the build. | The build writes the file. |
| Noun groups | the mine rebuild queue slot check | the check for a free queue slot before a mine rebuild |
| Links between sentences | The slot is taken, so the module waits. | The slot is taken. Because of this, the module waits. |

The last example shows how to keep the reason after a split. The short sentence before
the split is also correct, so split only when the sentence is too long.

## Rules we relax

| Rule | Relaxation | Reason |
|---|---|---|
| Only words from the approved dictionary | Plain common words are allowed. There is no dictionary check. | The dictionary is copyrighted and made for aerospace. Contributors cannot check against it. |
| Only approved technical nouns and verbs | Use the terms below, code identifiers, game terms and UI labels. | They must match the screen and the code. |
| Active voice | The passive is allowed when the actor is not known or not important ("the file is ignored"). | An invented actor can add a false fact. |
| Sentence length | A sentence can be longer when a split would separate a condition from its result. A code span or a path counts as one word. | A condition is a fact. |
| No semicolon | Semicolons are allowed in table cells and code. | Split cells make a table hard to read. |
| Noun groups | A UI label or an established name can be longer. | Labels are verbatim. |
| Complete sentences | Fragments are allowed in headings, table cells, definition lists, the `ug-lead` line and `ug-def` defaults. | Readers scan reference text. |
| Technical nouns are not verbs | "log", "queue", "build", "release" and "tag" are also verbs. | This is normal software usage. |
| Signal words for warnings | WARNING and CAUTION labels are not necessary. | There is no physical risk. |
| Sentence form | Keep the fixed guide phrases "You want ..." and "Change it when". | They are part of the page structure. |
| American spelling | Use it in text that you edit. Do not change labels, identifiers or other text for it. | This prevents unnecessary changes. |

## Terms

Write these exactly as the source has them: identifiers, paths, UI labels and game
terms. Take each name from its source:

- Module names: the `ui.section.title` that the module registers.
- Dashboard tabs: `TAB_ORDER` in `src/kernel/92_ui_dashboard.js`.
- Labels: the `ui.js` and `settings.js` of the module. The labels of the Settings
  screen are in `src/kernel/93_ui_settings.js`.

Write game terms as the player sees them: home island, adventure map, star menu,
general, geologist, explorer, deposit, collectible, mason, buff, garrison, building
licence, tribute, mayor's house, gem pit, loadout, camp, treasure search.

### One meaning, one word

| Meaning | Use | Notes |
|---|---|---|
| Use a button | click | Not "press". Quoted UI text keeps its own word. |
| Set a switch | turn on, turn off | Not "switch on" or "enable". |
| The control for on and off | switch | "Quick toggle" is only for the menu entry. |
| The player's own zone | home island | "home zone" is only for the code term. |
| The product | steward | "Steward" at the start of a sentence, in labels and in identifiers. |
| The main window | dashboard | |
| The window with all settings | Settings screen | |
| The input file for a wave run | battle file | See [WAVES.md](WAVES.md). |
| The type of a deposit | deposit type | "kind" is for geologists and explorers. |
| Go on after a stop | continue | "Resume" is only for the command. |
| One cycle of the scheduler | tick | |
| One plan run of a module | pass | In the user guide, write "check". |

### Words that are not interchangeable

"hold", "wait", "pause", "skip" and "drop" have different meanings. Each one states a
different fact about what steward does.

| Word | Meaning |
|---|---|
| hold | Steward does not send. |
| wait | A step waits for a condition. |
| pause | A run stops and needs Resume. |
| skip | Steward passes an item now. |
| drop | Steward removes the item from the run or the queue. |

Do not replace one of these words with another one for style. Change the word only when
the code confirms the other meaning.

## Keep the facts

A change of wording must not change a fact.

- Keep each number, limit, warning and condition.
- Keep qualifiers: only, at least, up to, about, by default, unless, until, never.
- Do not swap "may", "can", "must" and "should". They state different facts.
- Keep the scope of "not".
- Do not add an actor, a cause or a number that the source text or the code does not
  give.
- If a text looks wrong, compare it with the code. Do not hide a correction in a change
  of wording. Report it or correct it as a separate change.
- Do not change a heading. Links and code comments cite it.

## Page structure

For the structure of a module page, see
[User guide page](MODULE_GUIDE.md#user-guide-page).

## Sources

The rules are paraphrased from public secondary pages. They are not checked against the
official specification, which you can request from
[asd-ste100.org](https://asd-ste100.org/).

- [Rule topics of Issue 9](https://simplified-english.co.uk/rules-ste9.html), a
  third-party page.
- [Simplified Technical English](https://en.wikipedia.org/wiki/Simplified_Technical_English)
  on Wikipedia.
- [ASD-STE100 Issue 9](https://www.tcworld.info/e-magazine/column/asd-ste100-issue-9-setting-a-standard-for-technical-documentation)
  in tcworld magazine.
