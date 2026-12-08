# RECLAIM — Municipal E-Waste Component Recovery & Atomic Allocation Portal

[![Frontend Deployment](https://img.shields.io/badge/Frontend-Vercel-black?logo=vercel)](https://e-waste-zeta-lovat.vercel.app)
[![Backend API](https://img.shields.io/badge/Backend-Render-46E3B7?logo=render)](https://e-waste-wqbk.onrender.com/api/components)
[![Database](https://img.shields.io/badge/Database-Neon%20PostgreSQL-00E599?logo=postgresql)](https://neon.tech)

**RECLAIM** is a full-stack, concurrency-safe municipal e-waste recovery and component allocation platform designed to connect municipal disassembly centers with university students, hardware repair technicians, and electronics hobbyists. Instead of shredding retired laptops and workstations in bulk, verified recyclers catalog individual salvaged components (RAM, NVMe SSDs, batteries, Wi-Fi cards, cooling modules) tagged to specific collection hubs, while buyers reserve parts atomically without race conditions.

- **Live Web Portal (Vercel):** https://e-waste-zeta-lovat.vercel.app
- **Live REST API (Render):** https://e-waste-wqbk.onrender.com/api
- **Repository:** https://github.com/Crystlfly/e-waste

---

## Key Features

- **Concurrency-Safe Reservations (`SELECT ... FOR UPDATE`):** Component reservations execute inside explicit PostgreSQL transactions (`BEGIN / COMMIT / ROLLBACK`) guarded by pessimistic row-level locks and `UNIQUE (component_id)` constraints, preventing double-booking under simultaneous buyer demand.
- **Role-Based Access Control (RBAC):** Secured with `bcryptjs` password hashing and `httpOnly`, `SameSite=None`, `Secure` JWT cookies (`reclaim_token`), isolating `recycler` inventory intake (`POST /api/inventory`) from `buyer` reservation and handover workflows. Includes one-click **Demo Buyer** and **Demo Recycler** session switchers.
- **Polymorphic Hardware Specifications (`JSONB`):** Stores heterogeneous technical attributes (e.g., DDR4 clock speeds and form factors vs. NVMe PCIe lanes and health percentages) in PostgreSQL `JSONB` columns without rigid schema migrations.
- **Multi-Facility Collection Hub Routing:** Associates dismantled parent units with specific municipal collection centers (e.g., *Greater Noida Sector-62 Municipal E-Waste Hub*, *Noida Sector-18 Depot*, *Ghaziabad Indirapuram Facility*, *Bennett University Campus Node*) surfaced on catalog cards and buyer pickup passes.
- **Automated 48-Hour Hold Expiration (`node-cron`):** Background worker runs every 15 minutes (`*/15 * * * *`) and on server boot to automatically revoke unclaimed `pending_pickup` holds older than 48 hours and return parts to `'available'` status.
- **Industrial Workbench & Custom SVG PCB Schematics:** Built with an alabaster and forest-green industrial UI featuring bespoke vector schematics for RAM, SSD, Battery, Network Card, and Cooling Module hardware classes, instant category filters, deep specification search, and a persistent pickup ticket ledger.

---

## System Architecture

```text
┌────────────────────────────────────┐      HTTPS / REST       ┌──────────────────────────────────────────┐
│         Presentation Tier          │ ──────────────────────► │       Application & Transaction Tier     │
│  Next.js (App Router), TypeScript  │  (credentials: include) │   Node.js, Express.js, JWT RBAC, Cron    │
│      Tailwind CSS (Vercel)         │ ◄────────────────────── │                (Render)                  │
└────────────────────────────────────┘       JSON + Cookie     └────────────────────┬─────────────────────┘
                                                                                    │ SQL / TLS (pg.Pool)
                                                                                    ▼
                                                               ┌──────────────────────────────────────────┐
                                                               │             Persistence Tier             │
                                                               │     Neon Serverless PostgreSQL (3NF)     │
                                                               │  users • parent_devices • components •   │
                                                               │   component_claims (FOR UPDATE + UNIQUE) │
                                                               └──────────────────────────────────────────┘
