require('dotenv').config();
const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cookieParser = require('cookie-parser');
const cron = require('node-cron');

const app = express();
const JWT_SECRET = process.env.JWT_SECRET || 'reclaim_dev_jwt_secret_2026';
const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:3000';
const IS_PROD = process.env.NODE_ENV === 'production';

app.use(express.json());
app.use(cookieParser());
app.use(
  cors({
    origin: FRONTEND_URL,
    credentials: true,
  })
);

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isValidUUID = (val) => typeof val === 'string' && UUID_REGEX.test(val);

const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: IS_PROD,
  sameSite: IS_PROD ? 'none' : 'lax',
  maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
};

function signUserCookie(res, user) {
  const token = jwt.sign(
    { id: user.id, email: user.email, role: user.role },
    JWT_SECRET,
    { expiresIn: '7d' }
  );
  res.cookie('reclaim_token', token, COOKIE_OPTIONS);
}

// Middleware: Verify JWT from httpOnly cookie
function requireAuth(req, res, next) {
  const token = req.cookies?.reclaim_token;
  if (!token) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired session token.' });
  }
}

// Middleware: Enforce Role-Based Access Control (RBAC)
function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        error: `Access denied. Required role: ${allowedRoles.join(' or ')}.`,
      });
    }
    next();
  };
}

// ==========================================
// AUTHENTICATION & RBAC ENDPOINTS
// ==========================================

app.post('/api/auth/register', async (req, res) => {
  const { email, password, role } = req.body;
  const cleanEmail = email?.trim().toLowerCase();
  const cleanRole = role === 'recycler' ? 'recycler' : 'buyer';

  if (!cleanEmail || !password || password.length < 6) {
    return res.status(400).json({ error: 'Valid email and password (min 6 chars) required.' });
  }

  try {
    const existing = await pool.query(`SELECT id FROM users WHERE email = $1`, [cleanEmail]);
    if (existing.rows.length > 0) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const result = await pool.query(
      `INSERT INTO users (email, role, password_hash)
       VALUES ($1, $2, $3)
       RETURNING id, email, role`,
      [cleanEmail, cleanRole, passwordHash]
    );

    const user = result.rows[0];
    signUserCookie(res, user);
    res.status(201).json({ user });
  } catch (err) {
    console.error('POST /api/auth/register error:', err);
    res.status(500).json({ error: 'Registration failed.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;
  const cleanEmail = email?.trim().toLowerCase();

  if (!cleanEmail || !password) {
    return res.status(400).json({ error: 'Email and password are required.' });
  }

  try {
    const result = await pool.query(
      `SELECT id, email, role, password_hash FROM users WHERE email = $1`,
      [cleanEmail]
    );

    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const dbUser = result.rows[0];
    if (!dbUser.password_hash) {
      return res.status(401).json({
        error: 'Seeded demo account has no password set. Use Quick Demo Switch or register a new account.',
      });
    }

    const valid = await bcrypt.compare(password, dbUser.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const user = { id: dbUser.id, email: dbUser.email, role: dbUser.role };
    signUserCookie(res, user);
    res.json({ user });
  } catch (err) {
    console.error('POST /api/auth/login error:', err);
    res.status(500).json({ error: 'Login failed.' });
  }
});

// Quick Demo Switcher for pre-seeded personas (student@bennett.edu.in / recycler@municipal.gov)
app.post('/api/auth/demo', async (req, res) => {
  const { role } = req.body;
  const targetEmail =
    role === 'recycler' ? 'recycler@municipal.gov' : 'student@bennett.edu.in';

  try {
    const result = await pool.query(
      `SELECT id, email, role FROM users WHERE email = $1`,
      [targetEmail]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Demo persona not found in users table.' });
    }
    const user = result.rows[0];
    signUserCookie(res, user);
    res.json({ user });
  } catch (err) {
    console.error('POST /api/auth/demo error:', err);
    res.status(500).json({ error: 'Failed to activate demo session.' });
  }
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

app.post('/api/auth/logout', (req, res) => {
  res.clearCookie('reclaim_token', COOKIE_OPTIONS);
  res.json({ success: true });
});

// ==========================================
// 1. PUBLIC CATALOG (Available Components + Facility Location)
// ==========================================
app.get('/api/components', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT 
        c.id, 
        c.component_category, 
        c.specifications, 
        c.status, 
        p.brand, 
        p.model, 
        p.device_type,
        p.condition,
        p.facility_name
      FROM salvaged_components c
      JOIN parent_devices p ON c.parent_device_id = p.id
      WHERE c.status = 'available'
      ORDER BY c.extracted_at DESC
    `);
    res.json(result.rows);
  } catch (err) {
    console.error('GET /api/components error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 2. ATOMIC CLAIM (RBAC: Buyer Only + FOR UPDATE Lock)
// ==========================================
app.post('/api/claim', requireAuth, requireRole('buyer'), async (req, res) => {
  const { componentId } = req.body;
  const buyerId = req.user.id;

  if (!isValidUUID(componentId)) {
    return res.status(400).json({ error: 'Valid componentId UUID is required.' });
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const checkRes = await client.query(
      `SELECT status FROM salvaged_components WHERE id = $1 FOR UPDATE`,
      [componentId]
    );

    if (checkRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Component not found.' });
    }

    if (checkRes.rows[0].status !== 'available') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Component has already been claimed by another user.' });
    }

    await client.query(
      `UPDATE salvaged_components SET status = 'claimed' WHERE id = $1`,
      [componentId]
    );

    const claimRes = await client.query(
      `INSERT INTO component_claims (buyer_id, component_id, claim_status) 
       VALUES ($1, $2, 'pending_pickup') RETURNING id, claimed_at`,
      [buyerId, componentId]
    );

    await client.query('COMMIT');
    res.json({
      success: true,
      claimId: claimRes.rows[0].id,
      claimedAt: claimRes.rows[0].claimed_at,
      message: 'Component successfully claimed!',
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('POST /api/claim error:', err);
    res.status(500).json({ error: 'Transaction failed during claim processing.' });
  } finally {
    client.release();
  }
});

// ==========================================
// 3. RECYCLER INTAKE (RBAC: Recycler Only + Multi-Facility Tagging)
// ==========================================
app.post('/api/inventory', requireAuth, requireRole('recycler'), async (req, res) => {
  const { deviceType, brand, model, condition, facilityName, components } = req.body;
  const recyclerId = req.user.id;

  if (!deviceType?.trim() || !brand?.trim() || !model?.trim()) {
    return res.status(400).json({ error: 'Device type, brand, and model are required.' });
  }
  if (!Array.isArray(components) || components.length === 0) {
    return res.status(400).json({ error: 'At least one extracted component is required.' });
  }

  const validComponents = components.filter(
    (c) => c && typeof c.category === 'string' && c.category.trim()
  );
  if (validComponents.length === 0) {
    return res.status(400).json({ error: 'At least one component with a valid category is required.' });
  }

  const cleanFacility =
    facilityName?.trim() || 'Greater Noida Sector-62 Municipal E-Waste Hub';

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const deviceRes = await client.query(
      `INSERT INTO parent_devices (recycler_id, device_type, brand, model, condition, facility_name) 
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [
        recyclerId,
        deviceType.trim(),
        brand.trim(),
        model.trim(),
        (condition || '').trim(),
        cleanFacility,
      ]
    );
    const parentDeviceId = deviceRes.rows[0].id;

    for (const comp of validComponents) {
      await client.query(
        `INSERT INTO salvaged_components (parent_device_id, component_category, specifications, status) 
         VALUES ($1, $2, $3, 'available')`,
        [parentDeviceId, comp.category.trim(), JSON.stringify(comp.specs || {})]
      );
    }

    await client.query('COMMIT');
    res.status(201).json({
      success: true,
      parentDeviceId,
      insertedCount: validComponents.length,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('POST /api/inventory error:', err);
    res.status(500).json({ error: 'Failed to record device inventory.' });
  } finally {
    client.release();
  }
});

// ==========================================
// 4. BUYER PICKUP LEDGER (Authenticated Buyer)
// ==========================================
app.get('/api/claims/my', requireAuth, requireRole('buyer'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT 
        cl.id AS claim_id,
        cl.claim_status,
        cl.claimed_at,
        c.id AS component_id,
        c.component_category,
        c.specifications,
        p.brand,
        p.model,
        p.device_type,
        p.facility_name
      FROM component_claims cl
      JOIN salvaged_components c ON cl.component_id = c.id
      JOIN parent_devices p ON c.parent_device_id = p.id
      WHERE cl.buyer_id = $1
      ORDER BY cl.claimed_at DESC`,
      [req.user.id]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('GET /api/claims/my error:', err);
    res.status(500).json({ error: 'Failed to fetch buyer claim history.' });
  }
});

// ==========================================
// 5. COMPLETE HANDOVER (Owner Buyer)
// ==========================================
app.post('/api/claims/:claimId/complete', requireAuth, requireRole('buyer'), async (req, res) => {
  const { claimId } = req.params;

  if (!isValidUUID(claimId)) {
    return res.status(400).json({ error: 'Invalid claimId UUID.' });
  }

  try {
    const result = await pool.query(
      `UPDATE component_claims 
       SET claim_status = 'completed' 
       WHERE id = $1 AND buyer_id = $2 AND claim_status = 'pending_pickup' 
       RETURNING *`,
      [claimId, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(400).json({ error: 'Claim not found, unauthorized, or already finalized.' });
    }
    res.json({ success: true, claim: result.rows[0] });
  } catch (err) {
    console.error('POST /complete error:', err);
    res.status(500).json({ error: 'Failed to mark pickup as completed.' });
  }
});

// ==========================================
// 6. CANCEL RESERVATION & ATOMICALLY RELEASE PART
// ==========================================
app.post('/api/claims/:claimId/cancel', requireAuth, requireRole('buyer'), async (req, res) => {
  const { claimId } = req.params;

  if (!isValidUUID(claimId)) {
    return res.status(400).json({ error: 'Invalid claimId UUID.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const claimRes = await client.query(
      `SELECT component_id, claim_status FROM component_claims 
       WHERE id = $1 AND buyer_id = $2 FOR UPDATE`,
      [claimId, req.user.id]
    );

    if (claimRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Reservation ticket not found.' });
    }

    if (claimRes.rows[0].claim_status !== 'pending_pickup') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Only pending pickups can be cancelled.' });
    }

    const { component_id } = claimRes.rows[0];

    await client.query(`DELETE FROM component_claims WHERE id = $1`, [claimId]);
    await client.query(
      `UPDATE salvaged_components SET status = 'available' WHERE id = $1`,
      [component_id]
    );

    await client.query('COMMIT');
    res.json({ success: true, message: 'Reservation cancelled and part returned to pool.' });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('POST /cancel error:', err);
    res.status(500).json({ error: 'Transaction failed during cancellation.' });
  } finally {
    client.release();
  }
});

// ==========================================
// 7. AUTOMATED 48-HOUR HOLD EXPIRATION WORKER (node-cron)
// ==========================================
async function releaseExpiredHolds() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const expiredRes = await client.query(`
      DELETE FROM component_claims
      WHERE claim_status = 'pending_pickup'
        AND claimed_at < NOW() - INTERVAL '48 hours'
      RETURNING component_id
    `);

    if (expiredRes.rows.length > 0) {
      const componentIds = expiredRes.rows.map((r) => r.component_id);
      await client.query(
        `UPDATE salvaged_components
         SET status = 'available'
         WHERE id = ANY($1::uuid[])`,
        [componentIds]
      );
      console.log(`[CRON] Released ${componentIds.length} expired 48h hold(s) back to pool.`);
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[CRON] Error releasing expired holds:', err);
  } finally {
    client.release();
  }
}

// Run every 15 minutes
cron.schedule('*/15 * * * *', releaseExpiredHolds);

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`Backend server running live on port ${PORT}`);
  releaseExpiredHolds(); // Sweep any stale holds immediately on boot
});