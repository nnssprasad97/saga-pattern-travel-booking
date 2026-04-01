# Travel Booking System — Saga Orchestration Pattern

## Overview

This project implements a multi-service travel booking system using the **Saga Orchestration Pattern**. A central **Orchestrator Service** coordinates a distributed transaction across four participant services: Flight, Hotel, Car, and Payment.

If any step in the booking process fails (or times out), the orchestrator automatically triggers **compensating transactions** to roll back all previously completed steps — ensuring the system stays in a consistent state without distributed locks (No Two-Phase Commit needed).

---

## Architecture

```
Client
  │
  ▼
Orchestrator (port 3000)   ←── PostgreSQL (state + audit log)
  │
  ├── Flight Service  (port 3001)
  ├── Hotel Service   (port 3002)
  ├── Car Service     (port 3003)
  └── Payment Service (port 3004)
```

### Services

| Service | Port | Responsibility |
|---|---|---|
| **Orchestrator** | 3000 | Coordinates the saga, manages state in DB |
| **Flight Service** | 3001 | Manages flight reservations |
| **Hotel Service** | 3002 | Manages hotel reservations |
| **Car Service** | 3003 | Manages car rentals |
| **Payment Service** | 3004 | Processes payments and refunds |
| **PostgreSQL** | 5432 | Stores saga state & immutable audit logs |

---

## Prerequisites

- [Docker](https://docs.docker.com/get-docker/)
- [Docker Compose](https://docs.docker.com/compose/install/)

---

## Environment Variables

An `.env.example` file is provided in the repository root. Create an `.env` file based on it (not necessary for docker-compose, but good for local dev):

```env
DATABASE_URL=postgresql://user:password@localhost:5432/sagas
FLIGHT_SERVICE_URL=http://localhost:3001
HOTEL_SERVICE_URL=http://localhost:3002
CAR_SERVICE_URL=http://localhost:3003
PAYMENT_SERVICE_URL=http://localhost:3004

POSTGRES_USER=user
POSTGRES_PASSWORD=password
POSTGRES_DB=sagas
```

---

## Running the System

```bash
docker-compose up --build
```

The orchestrator will automatically wait for the database and all participant services to pass their health checks before starting.

To verify all containers are healthy:

```bash
docker ps
```

To stop and clean up:

```bash
docker-compose down -v
```

---

## API Endpoints

### `POST /bookings`
Initiates a new booking saga (flight → hotel → car → payment).
Synchronously returns the final completion or failure result.

**Success Response (201 Created):**
```json
{
  "sagaId": "a-unique-uuid",
  "status": "COMPLETED",
  "steps": {
    "flightReservationId": "...",
    "hotelReservationId": "...",
    "carReservationId": "...",
    "paymentId": "..."
  }
}
```

**Failure Response (500 Internal Server Error):**
```json
{
  "sagaId": "a-unique-uuid",
  "status": "FAILED",
  "error": "Failed at RESERVE_HOTEL step"
}
```

### `GET /bookings/:sagaId`
Returns the current status of a saga.
```json
{
  "sagaId": "a-unique-uuid",
  "status": "COMPLETED",
  "createdAt": "2023-10-27T10:00:00Z",
  "steps": {
    "flightReservationId": "...",
    "hotelReservationId": "...",
    "carReservationId": "...",
    "paymentId": "..."
  }
}
```

### `GET /sagas/:sagaId/log`
Returns the full chronological audit log of every step in the saga.

---

## Test Scenarios

### 1. Happy Path — Successful Booking

```bash
curl -X POST http://localhost:3000/bookings \
  -H "Content-Type: application/json" \
  -d '{"userId": "user-123"}'
```

**Expected:** `201 Created` with `status: "COMPLETED"` and all four reservation IDs.

---

### 2. Simulated Failure & Compensation (Rollback)

Instructs the Hotel service to fail, causing the orchestrator to cancel the already-booked flight.

```bash
curl -X POST http://localhost:3000/bookings \
  -H "Content-Type: application/json" \
  -d '{"userId": "user-456", "failAt": "hotel"}'
```

**Expected:** `500 Internal Server Error` with `status: "FAILED"` and `error: "Failed at RESERVE_HOTEL step"`.

Check the audit log — you'll see `RESERVE_FLIGHT` completed, then `CANCEL_FLIGHT` executed:

```bash
curl http://localhost:3000/sagas/<sagaId>/log
```

---

### 3. Simulated Timeout & Compensation

Instructs the Payment service to delay 35 seconds. The 30-second Axios timeout fires and rolls back flight, hotel, and car reservations.

```bash
curl -X POST http://localhost:3000/bookings \
  -H "Content-Type: application/json" \
  -d '{"userId": "user-789", "delayAt": "payment"}'
```

**Expected:** ~30 seconds later, `500` with `status: "FAILED"` (Timeout).

---

## Checking Status & Logs

```bash
# Get saga status
curl http://localhost:3000/bookings/<sagaId>

# Get full audit log
curl http://localhost:3000/sagas/<sagaId>/log
```

---

## Supported `failAt` / `delayAt` Values

| Value | Effect |
|---|---|
| `"flight"` | Flight service returns 500 immediately |
| `"hotel"` | Hotel service returns 500 immediately |
| `"car"` | Car service returns 500 immediately |
| `"payment"` | Payment service returns 500 immediately |

Same values apply for `delayAt` — delays for 35 seconds (triggering the 30s orchestrator timeout).
