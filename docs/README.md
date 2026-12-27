# Project Documentation

This folder contains the technical documentation,
architecture decisions, API specifications, and
development notes for Krikbuzz Live.

## Contents

- [Authentication & Authorization](authentication.md) — API, admin promotion CLI, test database guard, known limitations.
- [Match REST API](api.md) — `GET /api/matches`, `GET /api/matches/:id/balls`, `POST /api/matches/:id/simulate`.
- [Live Match WebSocket](realtime.md) — the public `/ws` protocol, limits, origins, database pools.
- [AI features](ai.md) — ball commentary, chat moderation and Ask the Match: setup, design and tests.
- [50-client load test and production configuration](load-test.md) — the load-test script and the Render settings it needs.