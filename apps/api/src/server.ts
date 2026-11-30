import { app } from './app.js';
import { config } from './config.js';
import { expireStaleReservations } from './services/reservations.js';

const server = app.listen(config.port, '0.0.0.0', () => {
  console.log(JSON.stringify({ level: 'info', message: 'TicketMaestro API listening', port: config.port }));
});

// Releases unpaid reservations after their hold expires. Seated events also release lazily on the next booking.
let sweeping = false;
const sweeper = config.reservationSweepMs > 0 ? setInterval(() => {
  if (sweeping) return;
  sweeping = true;
  expireStaleReservations()
    .then(count => { if (count) console.log(JSON.stringify({ level: 'info', message: 'expired unpaid reservations released', count })); })
    .catch(error => console.error(JSON.stringify({ level: 'error', message: 'reservation sweep failed', error: error instanceof Error ? error.message : 'unknown' })))
    .finally(() => { sweeping = false; });
}, config.reservationSweepMs) : null;
sweeper?.unref();

function shutdown(signal: string) {
  console.log(JSON.stringify({ level: 'info', message: 'graceful shutdown', signal }));
  if (sweeper) clearInterval(sweeper);
  server.close(error => { if (error) process.exitCode = 1; process.exit(); });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
