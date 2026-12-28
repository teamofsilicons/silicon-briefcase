// Loaded before server.js. Node ends a request whose body takes over 5 minutes to arrive, which cut off big uploads on
// slow lines; Next has no setting for it. Same 15 minutes as Nginx, the /api proxy and the service.
import http from "node:http";

const createServer = http.createServer;
http.createServer = (...args) => Object.assign(createServer(...args), { requestTimeout: 900_000 });
