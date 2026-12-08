const express = require('express');
const cors = require('cors');
const path = require('path');
const { initDatabase } = require('./database/connection');
const { startOpenAIBatchPolling } = require('./services/openaiBatchMarkingService');
const { startContentPlannerPolling } = require('./services/contentPlannerService');
const { startGenerationJobWorkerPolling } = require('./services/generationJobWorkerService');
const { startVideoProcessingPolling } = require('./services/videoProcessingService');
const { scheduleFailedResponseCleanup } = require('./services/logger');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3001;
const basePath = (process.env.BASE_PATH || '').replace(/\/$/, '');

function parseTrustProxy(value) {
  if (value == null || value === '') return null;
  const raw = String(value).trim().toLowerCase();
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  const asNum = Number(raw);
  if (Number.isFinite(asNum)) return asNum;
  return value;
}

// Middleware
// Robust CORS: allow multiple frontend origins via CLIENT_URL or CLIENT_URLS (comma-separated)
const defaultOrigins = [
  'http://localhost:3000',
  'http://localhost:3001',
  'http://localhost:3002',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:5173',
  'http://localhost:5173',
];
const envOrigins = (process.env.CLIENT_URLS || process.env.CLIENT_URL || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);
const allowedOrigins = [...new Set([...envOrigins, ...defaultOrigins])];

const corsOptions = {
  origin: (origin, callback) => {
    if (!origin) return callback(null, true); // allow non-browser or same-origin
    if (allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error(`Not allowed by CORS: ${origin}`));
  },
  credentials: true,
  methods: ['GET','HEAD','PUT','PATCH','POST','DELETE','OPTIONS'],
  allowedHeaders: ['Content-Type','Authorization'],
  exposedHeaders: ['Content-Disposition']
};

const trustProxySetting = parseTrustProxy(process.env.TRUST_PROXY);
if (trustProxySetting != null) {
  app.set('trust proxy', trustProxySetting);
} else if (process.env.NODE_ENV === 'production') {
  // Production deployments commonly sit behind Nginx/Cloudflare/ELB and send X-Forwarded-For.
  app.set('trust proxy', 1);
}

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Baseline security headers (POPIA s19: reasonable technical safeguards).
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// Only lesson artwork is public. Everything else under uploads/ (student scripts,
// feedback videos, temp files, media processing) must never be served statically.
const PUBLIC_UPLOAD_DIRS = ['content-images', 'content-template-media'];
for (const dir of PUBLIC_UPLOAD_DIRS) {
  const root = path.join(__dirname, 'uploads', dir);
  app.use('/uploads/' + dir, express.static(root, { index: false, dotfiles: 'deny' }));
  if (basePath) {
    app.use(basePath + '/uploads/' + dir, express.static(root, { index: false, dotfiles: 'deny' }));
  }
}

// API router (mount at /api and optionally at BASE_PATH + /api when proxy forwards full path e.g. /tools/api)
const apiRouter = express.Router();
// AI usage per organisation and feature: requests (and the jobs they start) carry their context.
apiRouter.use(require('./services/aiUsageService').middleware);
// Add-on marketplace: whole sections that belong to an add-on are switched off when it is removed.
const { optionalAuth, requireAddon } = require('./middleware/auth');
require('./services/addonService').startHealthChecks();
apiRouter.use('/auth', require('./routes/auth'));
apiRouter.use('/upload', require('./routes/upload'));
apiRouter.use('/rubrics', require('./routes/rubrics'));
apiRouter.use('/mark', require('./routes/mark'));
apiRouter.use('/results', require('./routes/results'));
const batchesRouter = require('./routes/batches');
apiRouter.use('/batches', batchesRouter);
apiRouter.use('/rubric-generator', require('./routes/rubric-generator'));
apiRouter.use('/reports', require('./routes/reports'));
apiRouter.use('/mcq', require('./routes/mcq'));
apiRouter.use('/training', optionalAuth, requireAddon('model_training'), require('./routes/training'));
apiRouter.use('/local-models', require('./routes/local-models'));
apiRouter.use('/assessments', require('./routes/assessments'));
apiRouter.use('/content', require('./routes/content'));
apiRouter.use('/modules', require('./routes/modules'));
apiRouter.use('/courses', require('./routes/courses'));
apiRouter.use('/cohorts', require('./routes/cohorts'));
apiRouter.use('/moodle', optionalAuth, requireAddon('moodle_integration'), require('./routes/moodle'));
apiRouter.use('/slide-gen', optionalAuth, requireAddon('presentation_studio'), require('./routes/slideGen'));
apiRouter.use('/video-gen', optionalAuth, requireAddon('video_generator'), require('./routes/videoGen'));
apiRouter.use('/course-builder', optionalAuth, requireAddon('lesson_content'), require('./routes/courseBuilder'));
apiRouter.use('/privacy', require('./routes/privacy'));
apiRouter.use('/pptx-jobs', require('./routes/pptxJobs'));
apiRouter.use('/revisions', optionalAuth, requireAddon('revision_tracker'), require('./routes/revisions'));
apiRouter.use('/marketplace', require('./routes/marketplace'));
apiRouter.use('/reviewer', require('./routes/reviewer'));
apiRouter.use('/system', require('./routes/system'));
apiRouter.use('/ai-diagnostics', require('./routes/aiDiagnostics'));
apiRouter.get('/health', (req, res) => {
  res.json({ status: 'OK', timestamp: new Date().toISOString() });
});

app.use('/api', apiRouter);
if (basePath) {
  app.use(basePath + '/api', apiRouter);
  console.log('API also mounted at', basePath + '/api');
}

// Error handling middleware
app.use((err, req, res, next) => {
  console.error('Error:', err);
  res.status(500).json({
    error: 'Internal server error',
    message: process.env.NODE_ENV === 'development' ? err.message : 'Something went wrong'
  });
});

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

// Initialize database and start server
const startServer = async () => {
  try {
    await initDatabase();
    batchesRouter.recoverScheduledJobs();
    startOpenAIBatchPolling();
    startContentPlannerPolling();
    startGenerationJobWorkerPolling();
    startVideoProcessingPolling();
    scheduleFailedResponseCleanup();
    require('./services/webcamPolicyService').startMediaRetentionPurge();
    require('./services/lessonSummaryVideoService').startWorker();
    require('./services/courseBuilderService').markInterruptedJobs().catch(() => {});
    app.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
      console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
    });
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
};

startServer();
