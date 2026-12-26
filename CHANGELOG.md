# Changes

## 2.0.0 · 2026-12-26

The networks, the examples and the learning rates are the same as in 1.1.0, and so are the results of training. Networks saved or exported by versions 1.x open in this one.

### What to know before you update

- English is the default language: the lab at `/`, its guide at `/guide.html`, the command's messages. The Russian lab is at `/ru/`, the Russian guide at `/ru/guide.html`. The page remembers the language you choose.
- `--lang en` and `--lang ru` choose the page the command opens.

### New

- A new design: squared paper by day, a blackboard by night. On a wide screen the sheet, the network and the answer stand side by side, on a phone one below another. Without a choice of your own the theme follows the clock: dark from 20:00 to 07:00.
- The answer appears while you draw. Untick **Answer as I draw** to turn this off.
- Every neuron of the diagram is a picture: its cells show what each input adds to the sum and what it subtracts. The lines lead from the chosen neuron back to the drawing.
- **How this number is made** shows the largest terms of a sum, all of them on a map and all of them in a table.
- The convolutional network shows all the maps of a stage at once. The window, the filter and their products are shown side by side, and the animation starts at the cell with the largest number, not in an empty corner.
- Charts of the loss and the accuracy, a table of the epochs, and the held-out examples the network misreads: press one to open it on the sheet.
- When both networks have been trained, the answer of the other one to the same drawing stands next to the answer of the open one.
- Training of the fully connected network can now be stopped too. A new run continues the log, which keeps the last 100 epochs.
- The drawing stays after a reload and after a change of the language, while the tab is open.
- Drawing with the keyboard, undo with Ctrl+Z, a picture from the clipboard with Ctrl+V.
- The guide has pictures of the new page in the light and the dark theme, and the lesson plan can be opened in the lab.

### Fixed

- A small digit in a large photo was lost: the photo was squeezed to 16×16 before the digit was found. Now the digit is found first, even in uneven light and with the edge of a table in the frame.
- Thin pen lines in a photo or a scan were lost in part: the page took separate points and missed what lay between them. Now every cell gets the mean of the area it covers.
- A light digit on a transparent background gave an empty sheet.
- The answer disappeared after training. Now it is calculated again after every epoch.
- When training was stopped, the number of the epoch was wrong.
- Two tabs could overwrite each other's network. Now the page asks which one to keep.
- If the browser could not save a network, the page did not say so.
- The local server and the static copy now handle folders with an index page, the file types `.jpg`, `.webp`, `.woff2` and `.txt`, and addresses such as `//` and `/a:b`. A link inside the folder can no longer lead the server outside it.
- `npm run build:site` prepares all files first and then replaces them one by one. It refuses to write into the sources. `dist/site/` is always rebuilt, any other folder has to be empty or hold an earlier build of the lab. The list of its files, `site-files.json`, stays with the build: the next one removes what the lab has given up and stops before it overwrites a file of yours.

### For developers

- The pages are built from templates and dictionaries: `npm run build:pages`. The guide is built the same way, so Python is no longer needed for it.
- The tests check that both languages have the same texts, that the built pages are up to date and that the names in the guides are the names on the page.

## 1.1.0 · 2026-11-15

- The Zoom button for a projector and a large screen makes the whole page larger. The browser remembers the choice.
- Cancel in the correction dialog returns the field with the right answer to its previous value.
- The online version, without installation: https://neural-network-digit-recognition.pikov.expert/. A static copy: `npm run build:site`.
- A guide for teachers, links to the guides and to the source code at the bottom of the page.
- The page is ready for pikov.expert: canonical URL, Open Graph with a picture, schema.org, a link to all courses. The visit counter, Yandex Metrica without session recording or a click map, loads only on the domain of the online version.
- A guide for students at `/guide.html`, with a table of contents and a theme switch.

## 1.0.0 · 2026-11-15

The first release: two networks and the fixes after the audit of 14 November 2026. The AUD and R numbers come from the audit, see [docs/audits/codex](docs/audits/codex/README.md) (in Russian).

- AUD-01 to 03: the order of the outputs, the state of the answer and the preparation of built-in and uploaded pictures agree with each other.
- AUD-04 and 05, R-01 and R-04: held-out examples are separate from training. The right digit is chosen and one step is confirmed. Training and recognition are separate modes.
- AUD-06 and 07, R-02 and R-03: a calculation broken down into stages, a repeating animation of the current calculation with its controls, a table of incoming weights.
- AUD-08, 10 and 13: stricter checks of imported models, a consistent saved state, the loss is calculated from the logits.
- AUD-11: examples can be chosen with the keyboard.
- AUD-12: temporary handlers are removed after failed attempts, and the search for a free port does not go beyond 65535.
- R-05: the tests run on Node.js 20 and 24. Metadata for GitHub, instructions for npm, GitHub and a local archive, the contents of the package.
- R-06: the audits, the requirements and the acceptance criteria are kept in `docs/audits/codex/`.
- The second network, convolutional: two convolutions, ReLU, max pooling and softmax, 3,818 parameters, learning rate 0.03. The two networks share the drawing and have separate weights, logs, files and resets. Numerical tests check its convolution, pooling, gradients and import.
- After a reset and 12 epochs the fully connected network is right on 90% of the 80 training and 75% of the 20 held-out examples, the convolutional one on 100% of both. The learning rate of the convolutional network was chosen with the held-out examples in view, and there is no separate test set.
