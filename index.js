require('dotenv').config();
// Debug: print loaded env vars (avoid printing secrets in real apps)
console.log('Loaded MONGO_URL:', process.env.MONGO_URL);
console.log('Loaded DB_NAME:', process.env.DB_NAME);
console.log('Process cwd:', process.cwd());
const { Socket } = require('dgram');
const bodyParser = require('body-parser')
const express = require('express');

const app = express();
app.use(bodyParser.urlencoded({extended : false }))
app.use(bodyParser.json());
const http = require('http');
const { Server } = require('socket.io');
const server = http.createServer(app);
const io = require('socket.io')(server);

// Middleware for parsing JSON and URL-encoded data
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
// JSON parse error handler - returns 400 instead of crashing when client sends invalid JSON
app.use((err, req, res, next) => {
    if (err && err instanceof SyntaxError && err.status === 400 && 'body' in err) {
        console.error('Invalid JSON received:', err.message);
        return res.status(400).json({ error: 'Invalid JSON payload' });
    }
    next();
});

// Mount register routes (moved to services/register.js)
const registerRouter = require('./services/register');
app.use(registerRouter);

// Variables
const port = process.env.PORT || 3000;
const users = [];
// In-memory fallback storage moved to services/register.js

// Global error handlers to help debugging crashes
process.on('uncaughtException', (err) => {
    console.error('Uncaught exception:', err && err.stack ? err.stack : err);
});

process.on('unhandledRejection', (reason) => {
    console.error('Unhandled Rejection:', reason);
});





// Socket.io
io.on('connection', socket => {

const socketId = socket.id;
const userId = socket.handshake.query.userId;

// Remove existing user if already connected
const existingUserIndex = users.findIndex((element) => element.userId === userId);
if (existingUserIndex !== -1) {
    console.log(`User ${userId} already connected, removing old connection`);
    users.splice(existingUserIndex, 1);
}

users.push({userId : userId, socketId : socketId});
console.log(`New socket connection: ${userId} (Socket ID: ${socketId})`);
console.log(`Total connected users: ${users.length}`);
socket.on('send-message', (data)=>{
    console.log('📨 Raw data received:', JSON.stringify(data));
    
    // If data is a string, try to parse it as JSON
    if (typeof data === 'string') {
        try {
            data = JSON.parse(data);
            console.log('✅ Parsed JSON string to object');
        } catch (e) {
            console.log('❌ Failed to parse JSON string:', e.message);
            socket.emit('message-error', {error: 'Invalid JSON format'});
            return;
        }
    }
    
    // Validate data
    if (!data || !data.message) {
        console.log('❌ Invalid data format. Message is required');
        socket.emit('message-error', {error: 'Invalid message format'});
        return;
    }
    
    // Check if message is for a room or direct user
    if (data.roomId) {
        console.log(`Message intended for room: ${data.roomId}`);
        io.to(data.roomId).emit('receive-message', {
            message: data.message,
            from: userId,
            roomId: data.roomId,
            type: 'room',
            timestamp: new Date().toISOString()
        });
        console.log(`✅ Message sent to room ${data.roomId}`);
        socket.emit('message-sent', {roomId: data.roomId, message: data.message, status: 'delivered', type: 'room'});
    } else if (data.to) {
        console.log(`Message from ${userId}: "${data.message}" -> To: ${data.to}`);

        // Check if receiver exists
        const index = users.findIndex((element) => element.userId === data.to);
        if (index !== -1) {
            const receiverSocketId = users[index].socketId;
            console.log(`Sending message to ${data.to} (Socket ID: ${receiverSocketId})`);

            // Send the message
            io.to(receiverSocketId).emit('receive-message', {
                message: data.message,
                from: userId,
                to: data.to,
                type: 'private',
                timestamp: new Date().toISOString()
            });
            console.log(`✅ Message sent successfully to ${data.to}`);

            // Also send confirmation back to sender
            socket.emit('message-sent', {to: data.to, message: data.message, status: 'delivered', type: 'private'});
        } else {
            console.log(`❌ User ${data.to} not found in connected users`);
            console.log(`Available users: [${users.map(u => u.userId).join(', ')}]`);
            socket.emit('message-error', {error: 'User not found', to: data.to});
        }
    } else {
        console.log('❌ Neither roomId nor to specified');
        socket.emit('message-error', {error: 'Either roomId or to is required'});
    }

});

socket.on('disconnect', (event)=>{
    console.log(`socket connection ${userId} disconnected`)
    const index = users.findIndex((element)=>element.userId === userId);
    if (index !== -1) {
        users.splice(index,1);
    }
});

//join a person to a new room 
socket.on('join-room', (data)=>{
    console.log('🔵 join-room event received');
    console.log('📨 Raw room data:', JSON.stringify(data));
    console.log('📨 Data type:', typeof data);
    
    // Parse if string
    if (typeof data === 'string') {
        try {
            data = JSON.parse(data);
            console.log('✅ Parsed JSON string');
        } catch (e) {
            // It's just a plain string, use it as roomId
            console.log('ℹ️ Using plain string as roomId');
        }
    }
    
    const roomId = typeof data === 'string' ? data : data.roomId;
    console.log('🎯 Extracted roomId:', roomId);
    
    if (!roomId) {
        console.log('❌ No room ID provided');
        socket.emit('room-error', {error: 'Room ID is required'});
        return;
    }
    
    socket.join(roomId);  
    console.log(`✅ User ${userId} joined room ${roomId}`);
    console.log(`📋 Rooms user is in:`, Array.from(socket.rooms));
    socket.emit('room-joined', {roomId: roomId, userId: userId});
});

// leave a room 
socket.on('leave-room', (data)=>{
    const roomId = typeof data === 'string' ? data : data.roomId;
    
    if (!roomId) {
        console.log('❌ No room ID provided');
        socket.emit('room-error', {error: 'Room ID is required'});
        return;
    }
    
    socket.leave(roomId);
    console.log(`✅ User ${userId} left room ${roomId}`);
    socket.emit('room-left', {roomId: roomId, userId: userId});
});

});
app.get('/users', (req, res) => {
  res.json({
    connectedUsers: users,
    totalUsers: users.length
  });
});

// Health check for quick readiness probe
app.get('/health', (req, res) => {
    res.json({ ok: true, uptime: process.uptime() });
});

// Expose in-memory dev users for debugging (ONLY in non-production)
// dev-users route moved to services/register.js

// Server Listener
console.log('About to call server.listen with port =', port);
server.listen(port, () => {
    console.log(`Server is running on port: ${port}`);
});

 
