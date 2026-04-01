const express = require('express');
const { v4: uuidv4 } = require('uuid');
const app = express();
app.use(express.json());

app.get('/health', (req, res) => res.status(200).send('OK'));

app.post('/payments', async (req, res) => {
    const { failAt, delayAt } = req.body;

    // Handle Timeout Simulation
    if (delayAt === 'payment') {
        await new Promise(resolve => setTimeout(resolve, 35000));
    }

    // Handle Failure Simulation
    if (failAt === 'payment') {
        return res.status(500).json({ error: 'Simulated payment failure' });
    }

    res.status(201).json({ paymentId: uuidv4() });
});

app.post('/refunds', (req, res) => {
    console.log(`[payment] Processing refund for paymentId: ${req.body.paymentId}`);
    res.status(201).send();
});

app.listen(3000, () => console.log('Payment service running on port 3000'));
