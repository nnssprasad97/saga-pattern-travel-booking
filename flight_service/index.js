const express = require('express');
const { v4: uuidv4 } = require('uuid');
const app = express();
app.use(express.json());

const SERVICE_NAME = 'flight';

app.get('/health', (req, res) => res.status(200).send('OK'));

app.post('/reservations', async (req, res) => {
    const { failAt, delayAt } = req.body;

    // Handle Timeout Simulation
    if (delayAt === SERVICE_NAME) {
        await new Promise(resolve => setTimeout(resolve, 35000));
    }

    // Handle Failure Simulation
    if (failAt === SERVICE_NAME) {
        return res.status(500).json({ error: `Simulated failure in ${SERVICE_NAME} service` });
    }

    res.status(201).json({ reservationId: uuidv4() });
});

app.delete('/reservations/:id', (req, res) => {
    console.log(`[${SERVICE_NAME}] Cancelling reservation ${req.params.id}`);
    res.status(204).send();
});

app.listen(3000, () => console.log(`${SERVICE_NAME} service running on port 3000`));
