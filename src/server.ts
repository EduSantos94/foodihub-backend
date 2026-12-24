import './utils/utcTimezone.js';
import 'reflect-metadata';
import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { initializeDatabase } from './database/connection.js';
import authRoutes from './routes/auth.routes.js';
import storeRoutes from './routes/store.routes.js';
import adminStoreRoutes from './routes/admin.store.routes.js';
import adminAuditRoutes from './routes/admin.audit.routes.js';
import userRoutes from './routes/user.routes.js';
import productRoutes from './routes/product.routes.js';
import { categoryRoutes } from './routes/category.routes.js';
import { customerRoutes } from './routes/customer.routes.js';
import { supplierRoutes } from './routes/supplier.routes.js';
import { withdrawalRoutes } from './routes/withdrawal.routes.js';
import { fixedCostRoutes } from './routes/fixedCost.routes.js';
import { receivableRoutes } from './routes/receivables.routes.js';
import { payableRoutes } from './routes/payable.routes.js';
import { imageRoutes } from './routes/image.routes.js';
import { supplyRoutes } from './routes/supply.routes.js';
import { purchaseRoutes } from './routes/purchase.routes.js';
import { saleRoutes } from './routes/sale.routes.js';
import { integrationRoutes } from './routes/integration.routes.js';
import { reportRoutes } from './routes/report.routes.js';
import { IMPORT_PATH } from './utils/importPath.js';
import { startWebhookWorker } from './services/WebhookWorker.js';
import { auditSupportWrites } from './middleware/audit.js';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3333;

// Set TRUST_PROXY (e.g. 1) when running behind a reverse proxy, so rate limits see real client IPs
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);

// ==================== Middleware ====================
// Production serves the web app and the API from the same address (see deploy/Caddyfile), which needs no
// CORS at all. Set CORS_ORIGIN (comma separated) only when a browser app lives on another address.
const corsOrigins = (process.env.CORS_ORIGIN ?? '').split(',').map((o) => o.trim()).filter(Boolean);
app.use(cors(corsOrigins.length > 0 ? { origin: corsOrigins } : process.env.NODE_ENV === 'production' ? { origin: false } : undefined));
// Spreadsheet import routes read their own (bigger) body after authentication, see e.g. customer.routes.ts
const jsonBody = express.json();
app.use((req, res, next) => (IMPORT_PATH.test(req.path) ? next() : jsonBody(req, res, next)));
app.use(express.urlencoded({ extended: true }));
// Logs the writes a platform admin makes inside another store (support access)
app.use(auditSupportWrites);

// ==================== Routes ====================

// Health check
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    version: '1.0.0',
  });
});

// API Routes
app.use('/auth', authRoutes);
app.use('/api/stores', storeRoutes);
app.use('/api/admin/stores', adminStoreRoutes);
app.use('/api/admin/audit-logs', adminAuditRoutes);
app.use('/api/users', userRoutes);
app.use('/api/products', productRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/customers', customerRoutes);
app.use('/api/suppliers', supplierRoutes);
app.use('/api/images', imageRoutes);
app.use('/api/supplies', supplyRoutes);
app.use('/api/purchases', purchaseRoutes);
app.use('/api/sales', saleRoutes);
app.use('/api/integrations', integrationRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/withdrawals', withdrawalRoutes);
app.use('/api/fixed-costs', fixedCostRoutes);
app.use('/api/receivables', receivableRoutes);
app.use('/api/payables', payableRoutes);

// Welcome endpoint
app.get('/api', (req, res) => {
  res.json({
    success: true,
    message: 'Welcome to FoodiHub Backend API',
    version: '1.0.0',
    endpoints: {
      auth: '/auth',
      stores: '/api/stores',
      users: '/api/users',
      products: '/api/products',
      categories: '/api/categories',
      customers: '/api/customers',
      suppliers: '/api/suppliers',
      images: '/api/images',
      supplies: '/api/supplies',
      purchases: '/api/purchases',
      sales: '/api/sales',
      integrations: '/api/integrations',
    },
  });
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    success: false,
    error: 'Route not found',
    path: req.path,
    status_code: 404,
  });
});

// Error handler
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  console.error('Error:', err);
  res.status(500).json({
    success: false,
    error: err.message || 'Internal server error',
    status_code: 500,
    timestamp: new Date(),
  });
});

// ==================== Server Start ====================
const startServer = async () => {
  await initializeDatabase();
  startWebhookWorker();

  app.listen(PORT, () => {
    console.log(`\n🚀 Server running on port ${PORT}`);
    console.log(`📚 API Documentation: http://localhost:${PORT}/api`);
    console.log(`💚 Health Check: http://localhost:${PORT}/health\n`);
  });
};

startServer().catch((error) => {
  console.error('Failed to start server:', error);
  process.exit(1);
});

export default app;
