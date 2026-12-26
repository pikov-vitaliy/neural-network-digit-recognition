# Teaching with “Digit, layer by layer”

The lab shows how a neural network turns a picture into an answer and how one training step changes its weights. Here is how to prepare, what to show and what students usually ask. The parts of the page and the calculations are explained in the [guide](student-guide.md), and the [README](../README.md) tells you how to run the lab on your own computer. Names in bold are the names you see on the page.

## Before the lesson

### How to open it

| Way | When to use it | What you need |
|---|---|---|
| https://neural-network-digit-recognition.pikov.expert/ | There is internet in the room, or students repeat the lesson at home | A browser |
| `npx -y neural-network-digit-recognition@2.0.0` | You want your own copy | Node.js 20 or newer, internet for the first start |
| The archive of the package, see the [README](../README.md#run-it-on-your-computer) | There is no internet in the room | Node.js 20 or newer |

Give the students the link to the guide: https://neural-network-digit-recognition.pikov.expert/guide.html

The lab sends no drawings or models anywhere, so students can draw what they like.

### Five minutes to prepare

1. Open the lab on the computer with the projector and press **Zoom**. The text and the diagram become larger. Press it again to go back to the normal size.
2. Make a spare: train one network for 12 epochs, wait for the end, save it with **Export model**, then do the same with the other. If time runs short in the lesson, **Import model** brings them back in a second. The charts start empty after that: a file holds only the network.
3. Press **Reset** in both networks, so that the lesson starts from random weights. Leave **Fully connected** open.
4. Draw a line on the sheet to check the mouse or the pen, then clear it.

On a wide screen the short version of the plan below is always at hand: press **Lesson plan** at the top of the page.

## A lesson of 25–30 minutes

### The fully connected network, 15 minutes

1. **A network that knows nothing**, 2 minutes. Untick **Answer as I draw**, draw a large digit and ask what the network will say. Press **Recognise**, then tick **Answer as I draw** again. Take several examples below the sheet: before training the network calls every one of them a 4. The structure is there, the knowledge is not.
2. **The path of the signal**, 3 minutes. Go through the diagram from left to right: 256 cells, 16 neurons, 12 neurons, ten answers. Choose the most probable answer and show in **How this number is made** which terms made it. Then choose a neuron of layer 1: its map shows which cells push the sum up and which pull it down.
3. **One step**, 4 minutes. Draw a digit again. In **Teach it this picture** choose the right one and press **One step: this is N**. The line below shows its probability before and after. Take the examples again: now the network sees this digit almost everywhere. Ask why.
4. **A step taken apart**, 3 minutes. Press **Look inside the step**: the lab calculates the next step for the picture on the sheet. Go from the input to the new weight. The network stays as it is until **Apply this step**. If **Look inside the step** is grey, there is a held-out example on the sheet: take another one.
5. **Training on the examples**, 3 minutes. Press **Reset**, then **Train: 12 epochs**. It takes a few seconds and ends at 90% on the training examples and 75% on the held-out ones. Draw the digit from step 1 again and compare the answers. In **Learning log** open the misread examples and let the group suggest what might have confused the network.

### The convolutional network, 10 minutes

1. Open **Convolutional**. The drawing stays, but this network starts from random weights.
2. Stop the window of **Convolution 1** on a stroke, then on empty paper. The nine weights are the same, the sums are different.
3. Go to **Max pool 1**: of every four neighbouring numbers only the largest is kept, and the map becomes half as wide and half as high.
4. Press **Train: 12 epochs**. After a reset it ends at 100% on both the training and the held-out examples. Compare the answers of the two networks to the same drawing, ideally a crooked one.

### What to say at the end, 2–3 minutes

- An answer is a calculation with weights, and the weights came from the examples.
- Softmax shares 100% between the ten digits it knows. A large share is no guarantee.
- A high result on a hundred small pictures does not mean that the network can read everyone's handwriting.

The [experiments](student-guide.md#experiments) in the guide make good homework.

## Questions students ask

| Question | Short answer |
|---|---|
| Why is my digit misread if the accuracy is 75%? | The 75% is the share of correct answers on the 20 held-out examples. Your drawing may differ from them in shape, slant or thickness |
| Why is the convolutional network more accurate? | It looks for the same small shapes everywhere in the picture. The fully connected one learns every place separately |
| The network gives 99%. Is it right? | Not necessarily. Draw a letter: it will still name a digit, sometimes with high confidence |
| Why did other digits get worse after one step on my drawing? | A step fits the weights to one picture. Many examples, seen many times, keep the balance |
| Where is the intelligence here? | In the weights found by training. Large language models use gradients too, with millions of times more weights |

## If something goes wrong

| What you see | What to do |
|---|---|
| The text is too small for the back row | Press **Zoom** or enlarge the page in the browser: Ctrl and + |
| The network behaves strangely after the experiments | Press **Reset** or load the spare network with **Import model** |
| There is no internet | Start the lab from the archive. Try it at home first |
| The local copy does not see the network trained online | The browser keeps networks for each address separately. Carry it over with **Export model** and **Import model** |
| The browser did not open by itself | Open the address from the terminal. The lab works while the terminal is open, Ctrl+C stops it |
