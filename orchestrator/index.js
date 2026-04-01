const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { Pool } = require('pg');
const axios = require('axios');

const app = express();
app.use(express.json());

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

const SERVICES = {
    flight: process.env.FLIGHT_SERVICE_URL,
    hotel: process.env.HOTEL_SERVICE_URL,
    car: process.env.CAR_SERVICE_URL,
    payment: process.env.PAYMENT_SERVICE_URL
};

// Axios instance with 30s timeout to catch slow/hanging services
const client = axios.create({ timeout: 30000 });

app.get('/health', (req, res) => res.status(200).send('OK'));

// ---- DB Helpers ----

async function logSagaStep(sagaId, stepName, status, details = null) {
    await pool.query(
        'INSERT INTO saga_logs (saga_id, step_name, status, details) VALUES ($1, $2, $3, $4)',
        [sagaId, stepName, status, details]
    );
}

async function updateSagaStatus(sagaId, status, currentStep, resultData = null) {
    if (resultData) {
        await pool.query(
            'UPDATE sagas SET status = $1, current_step = $2, result_data = $3, updated_at = NOW() WHERE saga_id = $4',
            [status, currentStep, resultData, sagaId]
        );
    } else {
        await pool.query(
            'UPDATE sagas SET status = $1, current_step = $2, updated_at = NOW() WHERE saga_id = $3',
            [status, currentStep, sagaId]
        );
    }
}

// ---- POST /bookings — Initiate a new booking saga ----

app.post('/bookings', async (req, res) => {
    const sagaId = uuidv4();

    // Create saga record in DB, saving request data
    await pool.query(
        'INSERT INTO sagas (saga_id, status, current_step, request_data) VALUES ($1, $2, $3, $4)',
        [sagaId, 'STARTED', 'INIT', req.body]
    );

    // Track successful step IDs for compensation
    let state = {};
    let currentStepName = 'INIT';

    try {
        // Step 1: Reserve Flight
        currentStepName = 'RESERVE_FLIGHT';
        await updateSagaStatus(sagaId, 'IN_PROGRESS', currentStepName);
        await logSagaStep(sagaId, currentStepName, 'STARTED');
        const flightRes = await client.post(`${SERVICES.flight}/reservations`, req.body);
        state.flightReservationId = flightRes.data.reservationId;
        await logSagaStep(sagaId, currentStepName, 'COMPLETED', `id=${state.flightReservationId}`);

        // Step 2: Reserve Hotel
        currentStepName = 'RESERVE_HOTEL';
        await updateSagaStatus(sagaId, 'IN_PROGRESS', currentStepName);
        await logSagaStep(sagaId, currentStepName, 'STARTED');
        const hotelRes = await client.post(`${SERVICES.hotel}/reservations`, req.body);
        state.hotelReservationId = hotelRes.data.reservationId;
        await logSagaStep(sagaId, currentStepName, 'COMPLETED', `id=${state.hotelReservationId}`);

        // Step 3: Reserve Car
        currentStepName = 'RESERVE_CAR';
        await updateSagaStatus(sagaId, 'IN_PROGRESS', currentStepName);
        await logSagaStep(sagaId, currentStepName, 'STARTED');
        const carRes = await client.post(`${SERVICES.car}/reservations`, req.body);
        state.carReservationId = carRes.data.reservationId;
        await logSagaStep(sagaId, currentStepName, 'COMPLETED', `id=${state.carReservationId}`);

        // Step 4: Process Payment
        currentStepName = 'PROCESS_PAYMENT';
        await updateSagaStatus(sagaId, 'IN_PROGRESS', currentStepName);
        await logSagaStep(sagaId, currentStepName, 'STARTED');
        const payRes = await client.post(`${SERVICES.payment}/payments`, req.body);
        state.paymentId = payRes.data.paymentId;
        await logSagaStep(sagaId, currentStepName, 'COMPLETED', `id=${state.paymentId}`);

        // All steps succeeded
        await updateSagaStatus(sagaId, 'COMPLETED', 'FINISHED', state);
        return res.status(201).json({
            sagaId,
            status: 'COMPLETED',
            steps: state
        });

    } catch (error) {
        // Determine failure type
        const isTimeout = error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT';
        const errorMsg = isTimeout ? 'Timeout' : 'Service Failure';
        const failedAt = error.config ? error.config.url : 'UNKNOWN';

        console.error(`[saga:${sagaId}] FAILED — ${errorMsg} at ${failedAt}`);
        await logSagaStep(sagaId, 'SAGA_FAILED', 'FAILED', `${errorMsg} at: ${failedAt}`);

        // ---- Compensating Transactions (reverse order) ----

        if (state.paymentId) {
            await logSagaStep(sagaId, 'REFUND_PAYMENT', 'STARTED');
            try {
                await client.post(`${SERVICES.payment}/refunds`, { paymentId: state.paymentId });
                await logSagaStep(sagaId, 'REFUND_PAYMENT', 'COMPLETED');
            } catch (e) {
                console.error(`[saga:${sagaId}] Refund failed:`, e.message);
                await logSagaStep(sagaId, 'REFUND_PAYMENT', 'FAILED', e.message);
            }
        }

        if (state.carReservationId) {
            await logSagaStep(sagaId, 'CANCEL_CAR', 'STARTED');
            try {
                await client.delete(`${SERVICES.car}/reservations/${state.carReservationId}`);
                await logSagaStep(sagaId, 'CANCEL_CAR', 'COMPLETED');
            } catch (e) {
                console.error(`[saga:${sagaId}] Car cancel failed:`, e.message);
                await logSagaStep(sagaId, 'CANCEL_CAR', 'FAILED', e.message);
            }
        }

        if (state.hotelReservationId) {
            await logSagaStep(sagaId, 'CANCEL_HOTEL', 'STARTED');
            try {
                await client.delete(`${SERVICES.hotel}/reservations/${state.hotelReservationId}`);
                await logSagaStep(sagaId, 'CANCEL_HOTEL', 'COMPLETED');
            } catch (e) {
                console.error(`[saga:${sagaId}] Hotel cancel failed:`, e.message);
                await logSagaStep(sagaId, 'CANCEL_HOTEL', 'FAILED', e.message);
            }
        }

        if (state.flightReservationId) {
            await logSagaStep(sagaId, 'CANCEL_FLIGHT', 'STARTED');
            try {
                await client.delete(`${SERVICES.flight}/reservations/${state.flightReservationId}`);
                await logSagaStep(sagaId, 'CANCEL_FLIGHT', 'COMPLETED');
            } catch (e) {
                console.error(`[saga:${sagaId}] Flight cancel failed:`, e.message);
                await logSagaStep(sagaId, 'CANCEL_FLIGHT', 'FAILED', e.message);
            }
        }

        await updateSagaStatus(sagaId, 'FAILED', 'COMPENSATED');
        return res.status(500).json({
            sagaId,
            status: 'FAILED',
            error: `Failed at ${currentStepName} step`
        });
    }
});

// ---- GET /bookings/:sagaId — Get saga status ----

app.get('/bookings/:sagaId', async (req, res) => {
    try {
        const { rows } = await pool.query(
            'SELECT * FROM sagas WHERE saga_id = $1',
            [req.params.sagaId]
        );
        if (rows.length === 0) {
            return res.status(404).json({ error: 'Saga not found' });
        }
        const saga = rows[0];
        
        const responseData = {
            sagaId: saga.saga_id,
            status: saga.status,
            createdAt: saga.created_at
        };
        
        if (saga.result_data) {
            responseData.steps = saga.result_data;
        }

        res.status(200).json(responseData);
    } catch (err) {
        console.error('Error fetching saga:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ---- GET /sagas/:sagaId/log — Get saga audit log ----

app.get('/sagas/:sagaId/log', async (req, res) => {
    try {
        const { rows } = await pool.query(
            'SELECT * FROM saga_logs WHERE saga_id = $1 ORDER BY log_id ASC',
            [req.params.sagaId]
        );
        const logs = rows.map(r => ({
            stepName: r.step_name,
            status: r.status,
            timestamp: r.created_at,
            details: r.details
        }));
        res.status(200).json({ sagaId: req.params.sagaId, logs });
    } catch (err) {
        console.error('Error fetching saga logs:', err.message);
        res.status(500).json({ error: err.message });
    }
});

app.listen(3000, () => console.log('Orchestrator running on port 3000'));
