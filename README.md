# Digit, layer by layer

English · [Русский](README.ru.md)

[![npm](https://img.shields.io/npm/v/neural-network-digit-recognition.svg)](https://www.npmjs.com/package/neural-network-digit-recognition)
[![CI](https://github.com/pikov-vitaliy/neural-network-digit-recognition/actions/workflows/ci.yml/badge.svg)](https://github.com/pikov-vitaliy/neural-network-digit-recognition/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Draw a digit, and two small neural networks read it while you watch. Open any neuron and check its number on paper, follow one training step in numbers, or train a network on 80 examples and watch it make fewer mistakes.

Try it in the browser: https://neural-network-digit-recognition.pikov.expert/

![The fully connected network reads a drawn digit](docs/screenshots/mlp.png)

The lab was made for a course on artificial intelligence for engineers. It has no dependencies, there is nothing to build before the start, and it needs no internet once it is on your computer.

- [Guide](docs/student-guide.md): what is on the page, the first ten minutes, eight experiments, a glossary.
- [For teachers](docs/teacher-guide.md): how to prepare, a plan for 25–30 minutes, questions students ask.
- [Changes](CHANGELOG.md)

## Run it on your computer

You need [Node.js](https://nodejs.org/) 20 or newer. On Windows one PowerShell command installs it:

```powershell
winget install OpenJS.NodeJS.LTS
```

Answer Yes if Windows asks for permission, then close the terminal and open a new one. `node -v` prints the version. Without winget, take the LTS installer from [nodejs.org](https://nodejs.org/).

Start the lab from npm:

```powershell
npx -y neural-network-digit-recognition@2.0.0
```

The browser opens by itself. Press Ctrl+C in the terminal to stop the lab: closing the tab does not stop it.

| Option | What it does |
|---|---|
| `--lang en`, `--lang ru` | Open the English or the Russian page. Without it the page opens in the language you last chose, or in English the first time |
| `--port N` | The first port to try, 4173 by default. If it is taken, the next ones are tried, up to ten in all. `--port 0` takes any free port |
| `--no-open` | Start without opening a browser |
| `--version`, `--help` | Print the version or the options |

The server accepts connections only from this computer, at `127.0.0.1`.

The same version straight from GitHub (needs Git):

```powershell
npx -y github:pikov-vitaliy/neural-network-digit-recognition#v2.0.0
```

For a computer without internet, make an archive with `npm pack neural-network-digit-recognition@2.0.0`, copy it to that computer and start the lab from the folder it is in:

```powershell
npx --yes --offline --package=./neural-network-digit-recognition-2.0.0.tgz neural-network-digit-recognition
```

## The two networks

![The convolutional network: feature maps and the calculation of one window](docs/screenshots/cnn.png)

| | Fully connected | Convolutional |
|---|---|---|
| Layers | 256 inputs, 16 and 12 sigmoid neurons, 10 softmax outputs | 16×16 input, 8 filters 3×3 with ReLU, max pooling, 16 filters 3×3 with ReLU, max pooling, 10 softmax outputs |
| Parameters | 4,446: 4,408 weights and 38 biases | 3,818: 3,784 weights and 34 biases |
| Learning rate | 0.35 for one step, 0.3 for the epochs | 0.03 |
| Accuracy after 12 epochs, 80 training examples | 90% | 100% |
| Accuracy after 12 epochs, 20 held-out examples | 75% (15 of 20) | 100% (20 of 20) |
| Loss on the training examples | 0.256554 | 0.004967 |

The last three rows are the result of **Reset** and one run of **Train: 12 epochs**, 960 steps. The starting weights and the order of the examples are fixed, so you will get the same numbers.

Both networks learn by backpropagation, one example at a time. The loss is cross-entropy, calculated from the logits, the sums before softmax. The code is plain JavaScript: [fully connected](src/shared/neural-network.js), [convolutional](src/shared/cnn-network.js).

The examples are 100 pictures of 16×16 made by a program: ten variants of each digit in two shapes, with different shifts, slants, stroke thickness and noise. No external data set is used.

Two things to keep in mind:

- The set is tiny, and the learning rate of the convolutional network was chosen with the held-out examples in view. The table compares two networks on this set. It does not say how well they read handwriting.
- Softmax shares 100% between the ten digits the network knows. If you draw a letter, the answer is still a digit, sometimes with high confidence.

## Your drawings and models

Everything is calculated in the browser. Drawings, pictures and models are not sent anywhere.

The browser keeps a trained network for one address only, including the port. On another port or in another browser it will not be there: move it with **Export model** and **Import model**. Networks trained in versions 1.x open in 2.0.

The online version counts visits and clicks on links with Yandex Metrica, like the rest of pikov.expert. Session recording and the click map are off. The copy on your computer has no counter.

## Development

```powershell
git clone https://github.com/pikov-vitaliy/neural-network-digit-recognition.git
cd neural-network-digit-recognition
npm start
npm test
```

| Command | What it does |
|---|---|
| `npm start -- --port 0` | Start the lab from source, with the same options |
| `npm test` | Run the tests |
| `npm run build:pages` | Build the pages of the lab and of the guide in both languages |
| `npm run build:site` | Build a static copy in `dist/site/` for any web server. It has to be served from the root of a domain |
| `npm run generate` | Generate the 100 examples again |

`src/shared/` holds the networks and the code that prepares the picture, `public/js/` the page scripts, `src/pages/` and `public/js/locales/` the texts, `src/server.js` and `src/cli.js` the local server and the command. The page of the guide is built from `docs/student-guide.md` and `docs/student-guide.ru.md`.

`scripts/verify-lab.py`, `verify-cnn.py` and `verify-page.py` test the page in a real browser. They need Python with Playwright and its browser (`python -m playwright install chromium`) and a running lab; `verify-page.py` also needs a running lab of version 1.1.0. `--help` prints their options and the addresses they expect. Records of the earlier audits are in [docs/audits](docs/audits/codex/README.md), in Russian.

## If it does not start

| What you see | What to do |
|---|---|
| `node` or `npm` is not found | Install Node.js and open a new terminal |
| PowerShell refuses to run `npm.ps1` or `npx.ps1` | Write `npm.cmd` or `npx.cmd` instead, with the same options |
| All ports are taken | Add `--port 0` |
| The browser did not open | Open the address from the terminal yourself |
| npm or GitHub returns 404 | Check the name and the version against this page |

## Licence

[MIT](LICENSE) for both the code and the 100 examples. The fonts in the package, Golos Text and JetBrains Mono, are under the SIL Open Font License.
