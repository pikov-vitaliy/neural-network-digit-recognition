# Guide to the lab “Digit, layer by layer”

You draw a digit, and two small neural networks read it. The lab shows how they arrive at the answer and how they learn: any neuron can be opened and its number checked on paper. Nothing has to be installed, a browser is enough.

The lab: https://neural-network-digit-recognition.pikov.expert/

Start with the [first ten minutes](#first-ten-minutes), then try the [experiments](#experiments). If a word is new to you, look it up in the [glossary](#glossary). Names in bold are the names you see on the page.

## What is on the page

![The page of the lab with its seven parts numbered](../public/guide/page.en.png "The seven parts of the page")

| | Part | What it shows |
|---|---|---|
| 1 | **Draw a digit** | The sheet of 16 × 16 cells. Draw on it, take a ready-made example or open a picture |
| 2 | **Inside the network** | The path of the signal from the picture to the answer |
| 3 | **The network says** | The answer and the probability of each digit |
| 4 | **Training** | Training on the examples, the loss and the accuracy |
| 5 | **How this number is made** | The calculation behind the neuron you have chosen |
| 6 | **Teach it this picture** | One training step on the picture from the sheet |
| 7 | **Learning log** | Charts of the loss and the accuracy, misread examples, saving and loading a network |

On a narrow screen the parts stand one below another. While the answer is out of sight, it is repeated at the bottom of the screen.

### The top of the page

**Fully connected** and **Convolutional** are the two networks. They share the drawing, but each learns on its own.

**Zoom** makes the page larger for a projector. A narrow window does not have this button. The button in the right corner changes the theme. Until you press it, the page is dark from 20:00 to 07:00 and light during the day. **Русский** opens the Russian version.

### The sheet

- Draw with a mouse, a pen or a finger. On a keyboard, arrow keys move the pen, Shift with an arrow draws a line and Space puts a dot.
- The digits below the sheet are ready-made examples. Press the same digit again to get another variant, or open **All 100 examples**.
- **Open a picture** takes a photo or a scan of one digit: PNG, JPEG, WebP, GIF or BMP, up to 10 MB. You can also drop the file on the sheet or paste it with Ctrl+V.
- The curved arrow undoes the last change, and the cross clears the sheet.
- Untick **Answer as I draw** to get the answer only when you press **Recognise**.

The network does not get the sheet itself. The lab finds the digit on it, scales it to 12 cells along its longer side and centres it in a 16 × 16 grid. So the network gets a digit of the same size in the middle, however large the drawing is and wherever it is on the sheet.

## First ten minutes

The lab remembers its networks. If it has been used in this browser before, press **Reset** in the **Learning log** of both networks to start from the beginning, then open **Fully connected**. **Answer as I draw** has to be on and **Freeze the weights** off.

1. Press a few digits below the sheet. The network answers at once, but it is guessing: its weights are random numbers.
2. Draw a digit of your own. In **Teach it this picture** choose which digit it really is and press **One step: this is N**. The line below says how the probability of that digit has changed.
3. Repeat the step a few times, then go back to the examples. The network now sees your digit everywhere: one picture cannot teach it all ten.
4. Press **Train: 12 epochs**. The network goes through 80 examples twelve times. Each of these passes is called an epoch and gets a column: its outline is the accuracy on these 80 examples, the filled part is the accuracy on 20 others that the network never learns from.
5. Clear the sheet, draw your digit again and compare the answer with the first one.
6. Choose a neuron in **Inside the network** and find its calculation in **How this number is made**.
7. Open **Convolutional** and train it too. The drawing stays, but this network starts from random weights.

## Inside the fully connected network

### How the signal goes

The picture is 256 numbers, one for each cell, or pixel: 0 is an empty cell, 1 is a cell full of ink. They go to a layer of 16 neurons, from there to a layer of 12 and then to the ten answers.

A neuron multiplies every signal `a` it gets by the weight `w` of its link, adds the products together and adds its bias `b`. This is the sum `z`. In the layers of 16 and 12 neurons, called hidden layers, the sigmoid function squeezes the sum into the range from 0 to 1, and the result goes on as the signal of the neuron. The ten sums at the end go through softmax. It turns them into probabilities that add up to 100%.

The whole network is 4,408 weights and 38 biases. What it has learned is in these numbers and nowhere else.

### How to read the diagram

- A square is a neuron. Its cells show what each input adds to the sum: green adds, orange subtracts. The bar beside the square shows the signal of the neuron: the longer it is, the stronger the signal.
- The lines lead back from the chosen neuron along the largest terms of its sum. A solid green line adds, a dashed orange one subtracts, a thicker line is a larger term. All other links take part in the sums too: press **All 4,408 links** to see them.
- The dots that run along the lines show the order of the calculation. They change nothing in the network. **Pause** stops them.

### How a number is made

![A neuron of the first layer: its map and its sum](../public/guide/number.en.png "The sum of one neuron")

The table shows the five largest terms, whatever their sign, the rest in one line, the bias, the sum and the signal. The map beside it shows every term. For layer 2 and for an answer the terms are bars. For a neuron of layer 1 the map has the same layout as the picture, so you can see which cells push the sum up and which pull it down. The switch **w** shows only the weights: they do not depend on the drawing.

### How the network learns

The network compares its answer with the right digit and calculates the loss, `−ln(p)`, where `p` is the probability it gave to that digit. The smaller `p` is, the larger the loss. Then it finds the gradient for every weight: how fast the loss grows when this weight grows. To make the loss smaller, the weight moves a little the other way: `w ← w − η × ∂L/∂w`. The learning rate `η` keeps the step small.

### One step, taken apart

![The window with the six stages of one training step](../public/guide/step.en.png "Six stages of one step")

**Look inside the step** follows one link through the whole calculation: the input, the sum, the activation, the loss, the gradient and the new weight. The step is only calculated here. The network changes when you press **Apply this step** at the last stage.

## Inside the convolutional network

### Filters

This network looks at the picture through a window of 3 × 3 cells. The window has nine weights and slides over the whole picture with the same weights in every place. Such a set of weights is a filter. Its results form a new picture, a feature map: large numbers appear where the window finds what the filter responds to.

### The stages

![The convolutional network with its feature maps](../public/guide/cnn.en.png "From the picture through the feature maps to the answer")

1. **Convolution 1**. Eight filters make eight maps of 16 × 16. Sums below zero become zero: this is the ReLU function.
2. **Max pool 1**. Of every four neighbouring numbers only the largest is passed on. The maps become 8 × 8.
3. **Convolution 2**. Sixteen filters, and each looks at all eight maps at once: 72 products in one sum.
4. **Max pool 2**. The largest of four once more. What remains is 16 maps of 4 × 4.
5. **Flatten**. The small maps are written out as one row of 256 numbers.
6. **Answer**. For each digit the 256 numbers are multiplied by its weights and added up together with its bias. Softmax turns the ten sums into probabilities.

Press the name of a stage, and the window goes to it. A press on a cell of a map stops the window, **Play** starts it again. The cells are small, so it is easier to set the exact place in the fields **Map**, **Row** and **Column**. **How this number is made** shows the numbers of the window, the filter, the products and the sum. At a convolution press a cell of the filter, at **Answer** a line of the sum, and then teach the network one picture: **See what the step did to one weight** shows this very weight before and after the step. At the other stages there is no weight to choose, and the page takes the middle one of the first filter.

### How it differs from the fully connected network

It has fewer numbers to adjust, 3,818 against 4,446, and reads this set better. After a reset and 12 epochs the fully connected network is right on 15 of the 20 held-out examples, the convolutional one on all 20. One of the reasons is the filters: they look for the same small shape in every place, while the fully connected network has to learn it for each place separately. Your own drawings may give a different result. Check it in [experiment 2](#experiment-2-two-networks-on-equal-terms).

## Saving a network

The networks run in your browser. Your drawings and models are not sent anywhere. The online version counts visits and clicks on links, like the rest of pikov.expert. A copy started on your own computer counts nothing.

A drawing stays while the tab is open. A trained network stays in the browser, and you will find it when you open the lab at the same address again. If the browser could not save it, the page says so.

**Export model** writes the network to a file, **Import model** reads it back, **Reset** brings back the random weights. The two networks have separate files. A file holds the weights and the number of steps, without the charts and the drawing.

If the lab is open in two tabs, each has its own copy of the network. When the copies differ, the page asks which of them to keep.

## Experiments

Every experiment ends with a question. Try it and answer for yourself. To compare the two networks, give them the same drawing.

### Experiment 1. What the network gets

Draw a small digit in a corner of the sheet and find the input in **Inside the network**. Where is the digit now and how large is it? What would happen without this?

### Experiment 2. Two networks on equal terms

Reset both networks and train each for 12 epochs. Wait until the first one has finished: opening the other network stops the training. Draw ten digits of your own. Which network is right more often?

### Experiment 3. Large, small and slanted

Draw the same digit across the whole sheet, then small, then slanted. All three are scaled to the same size, so the strokes of the small one become thicker. How do the probabilities change?

### Experiment 4. Not a digit

Draw a letter or a cross. What does the network say? Does a probability of 90% mean that the answer is right?

### Experiment 5. One picture many times

Reset a network and teach it the same picture ten times. What has happened to its answers on the other digits?

### Experiment 6. Known and unknown examples

Train the fully connected network and compare **Training accuracy** with **Held-out accuracy**. Why do they differ? Look at the misread examples in **Learning log**. Which of them would puzzle you too?

### Experiment 7. What a neuron looks for

Choose a neuron of layer 1 and switch its map from **w × a** to **w**. Now take another example. Which of the two maps has changed, and why?

### Experiment 8. The same filter in two places

In the convolutional network stop the window of **Convolution 1** on a stroke, then on empty paper. The filter is the same. Why are the sums `z` different?

## Questions and answers

### Why is my digit misread if the accuracy is 75%?

The 75% is the share of correct answers on the 20 held-out examples. Your drawing may differ from them in slant, shape or thickness.

### The network gives 99%. Is the answer right?

Not necessarily. Softmax always shares 100% between the ten digits the network knows. Show it a letter, and it will still name a digit, sometimes with high confidence.

### Why did it get worse on other digits after I taught it my drawing?

A step fits the weights to one picture. To read many different pictures, the network has to see many examples many times.

### What does the network learn from?

The set has 100 pictures of 16 × 16 made by a program: ten variants of each digit with different shifts, slants, stroke thickness and noise. The network learns from 80 of them. The other 20 are held out: they are used to check it, and the lab does not let the network learn from them when they are chosen as examples. It does not recognise such a picture in a file of yours, so do not teach the network with these 20 that way: the check would mean nothing any more. The set is very small, so high accuracy on it does not mean that the network can read everyone's handwriting.

### Where is the intelligence here?

In the weights that training has found. Large language models learn from their mistakes through gradients too, but they have millions of times more weights than this network.

## Glossary

| Word | Meaning |
|---|---|
| Neuron | A node of the network: it multiplies its signals by weights, adds them up and passes the sum through an activation function |
| Weight, `w` | The number on a link: how strongly and in which direction a signal acts on the next neuron |
| Bias, `b` | A number the neuron adds to its sum whatever the picture is |
| Hidden layer | A layer between the input and the answer. The fully connected network has two: of 16 and of 12 neurons |
| Activation function | Turns the sum of a neuron into its signal. Here it is sigmoid in the fully connected network and ReLU in the convolutional one |
| Softmax | Turns the ten sums into probabilities that add up to 100% |
| Loss | A number that says how far the answer is from the right one |
| Gradient | How the loss changes when a weight grows. Training moves the weight the other way |
| Learning rate, `η` | The number that sets how large a training step is |
| Epoch | One pass through all training examples |
| Filter | A small set of weights that slides over the picture, the same in every place |
| Convolution | A calculation in which a filter slides over the picture and in every place adds up its weights multiplied by the numbers under it |
| Feature map | The results of one filter in all places of the picture |
| Max pooling | Of several neighbouring numbers only the largest is passed on |
| Held-out examples | Pictures the network never learns from. They show how it copes with what it has not seen |

## If something goes wrong

| What you see | What to do |
|---|---|
| The text is too small | Press **Zoom** or enlarge the page in the browser: Ctrl and + |
| The answers have become strange after the experiments | Press **Reset** and train the network again, or load a saved file with **Import model** |
| **One step** cannot be pressed | Read the line under it. Choose the right digit, untick **Freeze the weights** or take another picture: the network does not learn from held-out examples |
| The page does not find the digit in the photo or misreads it | Use a photo of one digit, written with a thick pen and clearly darker or lighter than its background, and crop the photo around it |
| The trained network is missing on another computer or in another browser | A browser keeps networks for one address only. Carry them over with **Export model** and **Import model** |
| There is no internet in the classroom | Start the lab on your own computer, as described in the [README](https://github.com/pikov-vitaliy/neural-network-digit-recognition#readme) |
