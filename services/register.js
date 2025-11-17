const express = require('express');
const router = express.Router();
var MongoClient = require('mongodb').MongoClient;
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

// JWT secret (use a real secret in production via .env: JWT_SECRET=...)
const jwtSecret = process.env.JWT_SECRET || 'dev-temporary-secret-change-me';
if (!process.env.JWT_SECRET) {
    console.warn('JWT_SECRET not set in environment — using temporary dev secret. Do NOT use in production.');
}

function createToken(id, username) {
    try {
        const payload = { id: String(id), userName: username };
        return jwt.sign(payload, jwtSecret, { expiresIn: '7d' });
    } catch (e) {
        console.error('Failed to create JWT token:', e && e.message ? e.message : e);
        return null;
    }
}

// In-memory fallback storage used only when MongoDB is unreachable (development)
const devUsers = [];

// GET /register - simple HTML form for manual testing
router.get('/register', (req, res) => {
    res.send(`
        <html>
            <body>
                <h1>Register</h1>
                <form method="post" action="/register">
                    <label>Full name: <input name="fullname" /></label><br/>
                    <label>Username: <input name="username" /></label><br/>
                    <label>Password: <input name="password" type="password" /></label><br/>
                    <button type="submit">Register</button>
                </form>
            </body>
        </html>
    `);
});

// POST /register
router.post('/register', async (req, res) => {
    const reqTimeout = setTimeout(() => {
        if (!res.headersSent) {
            console.error('Request timed out (register)');
            try { res.status(504).json({ error: 'Request timeout' }); } catch (e) { /* ignore */ }
        }
    }, 7000);

    const safeJson = (obj, status = 200) => {
        if (!res.headersSent) {
            clearTimeout(reqTimeout);
            return res.status(status).json(obj);
        }
    };

    const safeSend = (body) => {
        if (!res.headersSent) {
            clearTimeout(reqTimeout);
            return res.send(body);
        }
    };

    if (!req.body) {
        return safeJson({ message: 'No body provided. Send JSON or form data.' }, 400);
    }

    const fullName = req.body.fullname || req.body.fullName;
    const userName = req.body.username;
    const password = req.body.password;

    console.log('register body:', req.body);

    if (!fullName || !userName || !password) {
        return safeJson({ message: 'please send all the required values!' }, 400);
    }

    // Password minimum length check
    if (typeof password === 'string' && password.length < 6) {
        // Return a clear message in Persian as requested
        return safeJson({ message: 'پسورد کوتاهه' }, 400);
    }

    // Validate required env vars before attempting DB connection
    if (!process.env.MONGO_URL) {
        console.error('MONGO_URL is not set in environment');
        return safeJson({ message: 'Server configuration error: MONGO_URL is not set' }, 500);
    }
    if (!process.env.DB_NAME) {
        console.error('DB_NAME is not set in environment');
        return safeJson({ message: 'Server configuration error: DB_NAME is not set' }, 500);
    }

    // Attempt MongoDB connection + insert using async/await. If it fails, fall back to in-memory storage.
    try {
        console.log('Attempting MongoDB connection...');
        const client = new MongoClient(process.env.MONGO_URL, { serverSelectionTimeoutMS: 2000 });
        await client.connect();
        console.log('MongoDB connected');
        const dbo = client.db(process.env.DB_NAME);
    const hashed = await bcrypt.hash(password, 10);
    const user = { fullName: fullName, userName: userName, password: hashed };

        // Check if user already exists (by username). If so, do not create a duplicate.
        const existingUser = await dbo.collection('users').findOne({ userName: userName });
        if (existingUser) {
            const existingId = existingUser._id ? existingUser._id.toString() : existingUser.id || existingUser._id;
            console.log('User already exists with id:', existingId);
            await client.close();

            // create token for existing user
            const token = createToken(existingId, userName);

            // If the request came from an HTML form, show a simple page informing the user.
            const contentType = (req.headers['content-type'] || '').toLowerCase();
            if (contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data')) {
                return safeSend(`
                    <html>
                      <body>
                        <h1>User already exists</h1>
                        <p>User ID: ${existingId}</p>
                        <a href="/">Go back</a>
                      </body>
                    </html>
                `);
            }

            return safeJson({ success: false, message: 'User already exists', existingId: existingId, token });
        }

        const result = await dbo.collection('users').insertOne(user);
        const newId = result.insertedId ? result.insertedId.toString() : result.insertedId;
        console.log('Inserted user id:', newId);
        await client.close();

        // If the request came from an HTML form, send a simple confirmation page
        const contentType = (req.headers['content-type'] || '').toLowerCase();
        if (contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data')) {
            return safeSend(`
                <html>
                  <body>
                    <h1>Registration successful</h1>
                    <p>User ID: ${newId}</p>
                    <a href="/">Go back</a>
                  </body>
                </html>
            `);
        }

        // Otherwise return JSON for API clients
        console.log('Returning JSON confirmation to API client');
        const token = createToken(newId, userName);
        return safeJson({ success: true, insertedId: newId, token });
    } catch (err) {
        console.log('MongoDB connection/insert error:', err && err.message ? err.message : err);
        // Development fallback: check if we already have this user in-memory; don't duplicate.
        // NOTE: This is for local development only. Do NOT use in production.
        const existingDev = devUsers.find(u => u.userName === userName);
        if (existingDev) {
            console.log('User already present in devUsers fallback with id:', existingDev.id);
            const token = createToken(existingDev.id, userName);
            return safeJson({ success: false, message: 'User already exists (dev fallback)', existingId: existingDev.id, token, note: 'in-memory' });
        }

        const devId = `dev-${Date.now()}`;
        devUsers.push({ id: devId, fullName: fullName, userName: userName, password: password, createdAt: new Date().toISOString() });
        console.log('Stored user in devUsers fallback with id:', devId);
        const token = createToken(devId, userName);
        return safeJson({ success: true, insertedId: devId, token, note: 'stored in-memory (dev fallback)' });
    }
});

// Expose in-memory dev users for debugging (ONLY in non-production)
if (process.env.NODE_ENV !== 'production') {
    router.get('/dev-users', (req, res) => {
        res.json({ count: devUsers.length, users: devUsers });
    });
}

module.exports = router;
