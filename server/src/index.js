const path = require('node:path');
const http = require('node:http');
const express = require('express');
const { Server } = require('socket.io');
const registerSignaling = require('./signaling');

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '127.0.0.1'; // this computer only

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'");
  res.set('X-Content-Type-Options', 'nosniff');
  next();
});
app.use(express.static(path.join(__dirname, '..', '..', 'web')));

const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 100000 });
registerSignaling(io);

server.listen(PORT, HOST, () => {
  console.log(`JSWEB Remote View: http://localhost:${PORT}`);
});
