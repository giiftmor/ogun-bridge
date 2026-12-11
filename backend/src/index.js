// CRITICAL: Load env vars before anything else
import dotenv from 'dotenv'

dotenv.config()

import express from 'express'
import { createServer } from 'http'
import { Server } from 'socket.io'
import cors from 'cors'
import helmet from 'helmet'
import rateLimit from 'express-rate-limit'
import cookieParser from 'cookie-parser'
import crypto from 'crypto'

import { healthRouter } from './routes/health.js'
import { dashboardRouter } from './routes/dashboard.js'
import { usersRouter } from './routes/users.js'
import { groupsRouter } from './routes/groups.js'
import { groupServicesRouter } from './routes/groupServices.js'
import { groupManagementRouter } from './routes/groupManagement.js'
import { schemaRouter } from './routes/schema.js'
import { changesRouter } from './routes/changes.js'
import { syncRouter } from './routes/sync.js'
import { logsRouter } from './routes/logs.js'
import { passwordRouter } from './routes/password.js'
import { auditRouter } from './routes/audit.js'
import { testRouter } from './routes/test.js'
import { mailRouter } from './routes/mail.js'
import { mailAdminRouter } from './routes/mailAdmin.js'
import { inviteRouter } from './routes/invite.js'
import { authRouter } from './routes/auth.js'
import { authorizeRouter } from './routes/authorize.js'
import { rbacRouter, registerApp, pushAppSchema } from './routes/rbac.js'
import { versionRouter } from './routes/versions.js'
import { searchRouter } from './routes/search.js'
import { operationsRouter } from './routes/operations.js'
import { onboardingRouter } from './routes/onboarding.js'
import { requireRegistrationSecret, requireAppApiKey } from "./middleware/apikey.js"
import { setupRouter } from './routes/setup.js'
import { adminRouter } from './routes/admin.js'
import { setupWebSocket } from './services/websocket.js'
import { startSchemaDiscoveryService, stopSchemaDiscoveryService } from './services/schemaDiscoveryService.js'
import { verifyCriticalServices } from './services/startupHealth.js'
import { getLivenessResponse } from './services/liveness.js'

import { addLogToCache } from './services/logCache.js'
import { startSyncService, stopSyncService } from './services/syncService.js'
import { logger } from './utils/logger.js'
import { AppError } from './utils/AppError.js'
import { initializeDatabase } from './lib/db.js'
import { markSetupComplete, createSuperAdminIfNeeded, verifyEnvVars } from './services/config.js'
import { authenticate, cleanupExpiredSessions } from './middleware/auth.js'

const app = express()
app.set('trust proxy', 1)
const httpServer = createServer(app)
const io = new Server(httpServer, {
  cors: {
    origin: process.env.CORS_ORIGIN || 'https://ogun.spectres.co.za',
    methods: ['GET', 'POST'],
  },
})

// Make io accessible globally for sync restarts
global.__io = io

// Make io accessible in routes via req.app.get('io')
app.set('io', io)

// Global rate limiter
const globalLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later' },
})

// Request ID middleware
app.use((req, res, next) => {
  req.id = crypto.randomUUID()
  res.setHeader('X-Request-Id', req.id)
  next()
})

// Middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "blob:"],
      fontSrc: ["'self'"],
      connectSrc: ["'self'", process.env.CORS_ORIGIN || 'https://ogun.spectres.co.za'],
      frameSrc: ["'none'"],
      objectSrc: ["'none'"],
    },
  },
}))
app.use(cors({
  origin: process.env.CORS_ORIGIN || 'https://ogun.spectres.co.za',
}))
app.use(express.json())
app.use(cookieParser())

// Request logging
app.use((req, res, next) => {
  logger.info(`${req.method} ${req.path}`, { requestId: req.id })
  next()
})

// Apply global rate limiter to all API routes
app.use('/api/', globalLimiter)

// WebSocket setup
setupWebSocket(io)

// Graceful shutdown. Socket.IO connections can keep httpServer.close() waiting
// forever, so force an exit after a short grace period.
let shuttingDown = false
const shutdown = () => {
  if (shuttingDown) return
  shuttingDown = true
  logger.info('Shutting down gracefully...')
  stopSyncService()
  stopSchemaDiscoveryService()
  io.close()
  httpServer.closeAllConnections?.()
  const forceExit = setTimeout(() => process.exit(0), 5000)
  forceExit.unref()
  httpServer.close(() => {
    clearTimeout(forceExit)
    logger.info('Server closed')
    process.exit(0)
  })
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)

// A single unawaited promise must not take the central authorizer offline.
process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Rejection:', { reason: reason?.message || reason, stack: reason?.stack })
})

process.on('uncaughtException', (error) => {
  logger.error('Uncaught Exception:', { error: error.message, stack: error.stack })
  shutdown()
})

// API Routes (FULL server only)
function setupFullRoutes() {
  // Health check (full mode)
  app.get('/health', (req, res) => {
    const { httpStatus, body } = getLivenessResponse('full')
    res.status(httpStatus).json(body)
  })
  app.use('/api/health', healthRouter)
  app.use('/api/setup', setupRouter)
  app.use('/api/dashboard', dashboardRouter)
  app.use('/api/users', usersRouter)
  app.use('/api/groups', groupsRouter)
  app.use('/api/groups-manager', groupServicesRouter)
  app.use('/api/groups-manager', groupManagementRouter)
  app.use('/api/schema', schemaRouter)
  app.use('/api/changes', changesRouter)
  app.use('/api/sync', syncRouter)
  app.use('/api/logs', logsRouter)
  app.use('/api/password', passwordRouter)
  app.use('/api/audit', auditRouter)
  app.use('/api/test', testRouter)
  app.use('/api/mail', mailRouter)
  app.use('/api/mail/admin', mailAdminRouter)
  app.use('/api/invite', inviteRouter)
  app.use('/api/auth', authRouter)
  app.use('/api/authorize', authorizeRouter)

  // App self-registration (no session auth - uses registration secret Bearer token)
  app.post('/api/rbac/register', requireRegistrationSecret, registerApp)
  app.post('/api/rbac/schema/:appSlug/push', requireAppApiKey, pushAppSchema)

  app.use('/api/rbac', authenticate, rbacRouter)
  app.use('/api/versions', versionRouter)
  app.use('/api/search', searchRouter)
  app.use('/api/onboarding', onboardingRouter)
  app.use('/api/operations', operationsRouter)
  app.use('/api/admin', authenticate, adminRouter)

  // 404 catch-all
  app.use('*', (req, res) => {
    res.status(404).json({ error: `Route not found: ${req.method} ${req.path}`, code: 'NOT_FOUND', status: 404 })
  })

  // Error handler
  app.use((err, req, res, next) => {
    if (err instanceof AppError) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        status: err.status,
        ...(Object.keys(err.details).length && { details: err.details }),
      })
    }
    logger.error('Unhandled error:', { error: err.message, stack: err.stack })
    res.status(500).json({ error: 'An unexpected error occurred', code: 'INTERNAL_ERROR', status: 500 })
  })
}

// Limited Routes (God-mode only - NO sync, NO auth)
function setupLimitedRoutes() {
  // Override /health to show limited status (503 so Docker sees the outage)
  app.get('/health', (req, res) => {
    const { httpStatus, body } = getLivenessResponse('limited')
    res.status(httpStatus).json(body)
  })
  // Auth routes (admin-login + providers work even in limited mode)
  app.use('/api/auth', authRouter)
  // Setup routes
  app.use('/api/setup', setupRouter)

  // 404 catch-all
  app.use('*', (req, res) => {
    res.status(404).json({ error: `Route not found: ${req.method} ${req.path}`, code: 'NOT_FOUND', status: 404 })
  })

  // Error handler
  app.use((err, req, res, next) => {
    if (err instanceof AppError) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        status: err.status,
        ...(Object.keys(err.details).length && { details: err.details }),
      })
    }
    logger.error('Unhandled error:', { error: err.message, stack: err.stack })
    res.status(500).json({ error: 'An unexpected error occurred', code: 'INTERNAL_ERROR', status: 500 })
  })
}

// Start FULL server (frontend + API + Sync)
function startFullServer() {
  setupFullRoutes()
  const PORT = process.env.PORT || 3333
  httpServer.listen(PORT, '0.0.0.0', async () => {
    logger.info(`Server running on port ${PORT}`)
    logger.info('WebSocket server ready')
    
    try {
      await addLogToCache({
        timestamp: new Date().toISOString(),
        level: 'info',
        message: `Ogun Bridge Backend started on port ${PORT}`,
        context: { service: 'startup' }
      })
    } catch (error) {
      logger.error('[startup] Failed to write startup log:', { error: error.message })
    }
    
    await startSyncService(io)
    
    // Start password expiration notification service (runs daily)
    const { startPasswordNotificationService } = await import('./services/passwordNotificationService.js')
    startPasswordNotificationService(24)
    const { startTempPasswordSweep } = await import('./services/passwordFlows.js')
    startTempPasswordSweep()
    startSchemaDiscoveryService(io)
    
    logger.info('Full server started - all services operational')

    const SESSION_CLEANUP_INTERVAL = 60 * 60 * 1000
    setInterval(() => {
      cleanupExpiredSessions().catch(err => {
        logger.error('Session cleanup failed:', err)
      })
    }, SESSION_CLEANUP_INTERVAL)

    cleanupExpiredSessions().catch(err => {
      logger.error('Initial session cleanup failed:', err)
    })
  })
}

// A transient dependency outage at boot must not strand the app in limited
// mode until someone restarts the container by hand.
function scheduleLimitedModeRecovery() {
  const timer = setInterval(async () => {
    try {
      const health = await verifyEnvVars()
      if (!health.db || !health.authentik) return

      clearInterval(timer)
      await markSetupComplete()
      logger.info('Services recovered - restarting into full mode')
      shutdown()
    } catch (error) {
      logger.warn('Limited-mode recovery check failed:', { error: error.message })
    }
  }, 60 * 1000)
  timer.unref()
}

// Start LIMITED server (frontend + /api/setup/* only)
async function startLimitedServer() {
  // Auto-create super admin from env vars so setup wizard skips the admin step
  try {
    await createSuperAdminIfNeeded()
  } catch (err) {
    logger.warn('Super admin creation skipped (may already exist):', err.message)
  }
  setupLimitedRoutes()
  const PORT = process.env.PORT || 3333
  httpServer.listen(PORT, '0.0.0.0', async () => {
    logger.info(`Limited server running on port ${PORT}`)
    logger.info('God-mode accessible at /god-mode')
    
    try {
      await addLogToCache({
        timestamp: new Date().toISOString(),
        level: 'info',
        message: `Ogun Bridge Backend started in LIMITED MODE`,
        context: { service: 'startup' }
      })
    } catch (error) {
      logger.error('[startup] Failed to write startup log:', { error: error.message })
    }
    
    logger.info('Sync service disabled until setup complete')
    scheduleLimitedModeRecovery()
  })
}

// Main async startup function
async function startServer() {
  try {
    // 1. Initialize database FIRST
    const dbReady = await initializeDatabase()
    if (!dbReady) {
      logger.error('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')
      logger.error('🚨 DATABASE CONNECTION FAILED')
      logger.error('🚨 Start limited server for DB configuration via /god-mode')
      logger.error('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')
      
      await startLimitedServer()
      return
    }

    // 2. Ensure super admin exists from .env vars
    try {
      await createSuperAdminIfNeeded()
    } catch (e) {
      logger.warn('Super admin auto-creation failed (may already exist):', e.message)
    }

    // 3. Verify encryption key availability (env-only, no DB storage)
    const { saveKeyToDB } = await import('./services/encryption.js')
    try {
      await saveKeyToDB()
    } catch (e) {
      logger.error('Failed to load encryption key:', e.message)
      logger.error('Starting limited server for configuration')
      await startLimitedServer()
      return
    }

    // 4. Health check critical services (BEFORE HTTP server starts)
    const health = await verifyCriticalServices(verifyEnvVars, { attempts: 3, delayMs: 3000 })
    
    const criticalHealthy = health.db && health.authentik
    
    if (!criticalHealthy) {
      logger.error('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')
      logger.error('🚨 GOD-MODE ACTIVE')
      logger.error('🚨 Reasons:')
      if (!health.db) logger.error('🚨   - Database connection failed')
      if (!health.authentik) logger.error('🚨   - Authentik OIDC not configured')
      logger.error('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')
      logger.info('Visit /god-mode to fix configurations')
      if (!health.smtp) logger.info('ℹ️  SMTP is optional but currently unavailable')
      
      await startLimitedServer()
      return
    }

    // 5. All critical services healthy → auto-disable setup
    logger.info('✅ All critical services healthy! Auto-completing setup...')
    if (health.smtp) {
      logger.info('✅ SMTP also available!')
    } else {
      logger.warn('⚠️  SMTP not available (optional)')
    }
    
    await markSetupComplete()
    logger.info('God-mode auto-disabled - setup complete!')

    // 6. Start FULL server (frontend + API + Sync)
    startFullServer()

  } catch (error) {
    logger.error('Failed to start server', { error: error.message })
    process.exit(1)
  }
}

// Validate required environment variables at startup
function validateRequiredEnv() {
  const required = [
    { var: 'ENCRYPTION_KEY', name: 'ENCRYPTION_KEY' },
    { var: 'SUPER_ADMIN_PASS', name: 'SUPER_ADMIN_PASS' },
    { var: 'DB_HOST', name: 'DB_HOST' },
    { var: 'DB_NAME', name: 'DB_NAME' },
    { var: 'DB_USER', name: 'DB_USER' },
    { var: 'DB_PASSWORD', name: 'DB_PASSWORD' },
    { var: 'AUTHENTIK_OIDC_ISSUER', name: 'AUTHENTIK_OIDC_ISSUER' },
    { var: 'AUTHENTIK_CLIENT_ID', name: 'AUTHENTIK_CLIENT_ID' },
    { var: 'AUTHENTIK_CLIENT_SECRET', name: 'AUTHENTIK_CLIENT_SECRET' },
    { var: 'SESSION_SECRET', name: 'SESSION_SECRET' },
  ]

  const missing = required.filter(r => !process.env[r.var])
  if (missing.length > 0) {
    logger.error('Missing required environment variables:', {
      missing: missing.map(r => r.name).join(', '),
    })
    logger.error('Set these in .env or docker-compose environment before starting.')
    process.exit(1)
  }
}

validateRequiredEnv()

// Start the server
startServer()
