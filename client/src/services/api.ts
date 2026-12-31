import axios from 'axios';

// App is always deployed at /tools (vite.config base: '/tools/').
// Dev uses a direct localhost URL; production always uses /tools/api.
const API_BASE_URL = import.meta.env.DEV
  ? (import.meta.env.VITE_API_URL || 'http://localhost:3001/api')
  : (import.meta.env.VITE_API_URL?.replace(/\/$/, '') || '/tools/api');

const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

const stripHtml = (value: string): string =>
  String(value || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const extractBlobErrorMessage = async (data: unknown): Promise<string | null> => {
  if (typeof Blob === 'undefined' || !(data instanceof Blob)) return null;
  const mime = String(data.type || '').toLowerCase();
  if (!mime.includes('text') && !mime.includes('json') && !mime.includes('html')) return null;
  try {
    const text = await data.text();
    const trimmed = String(text || '').trim();
    if (!trimmed) return null;
    if (mime.includes('json') || trimmed.startsWith('{')) {
      const parsed = JSON.parse(trimmed);
      const message = String(parsed?.error || parsed?.message || '').trim();
      if (message) return message;
    }
    const clean = stripHtml(trimmed);
    if (clean) return clean.slice(0, 280);
  } catch (_) {
    return null;
  }
  return null;
};

export const getApiErrorMessage = (error: any, fallback = 'Request failed'): string => {
  return String(
    error?.userMessage ||
    error?.response?.data?.error ||
    error?.response?.data?.message ||
    error?.message ||
    fallback
  ).trim();
};

// Request interceptor for logging and adding auth token
api.interceptors.request.use(
  (config) => {
    console.log(`Making ${config.method?.toUpperCase()} request to ${config.url}`);
    // Add auth token if available
    const token = localStorage.getItem('token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Response interceptor for error handling
api.interceptors.response.use(
  (response) => {
    return response;
  },
  async (error) => {
    const blobMessage = await extractBlobErrorMessage(error?.response?.data);
    if (blobMessage) {
      error.userMessage = blobMessage;
      if (error?.response?.status) {
        error.userMessage = `HTTP ${error.response.status}: ${blobMessage}`;
      }
    }
    console.error('API Error:', error.userMessage || error.response?.data || error.message);

    // Handle 401 unauthorized - clear auth and redirect to login
    if (error.response?.status === 401) {
      localStorage.removeItem('token');
      localStorage.removeItem('user');
      // Don't redirect here - let components handle it
    }
    
    // Provide more detailed error logging
    if (error.code === 'ERR_NETWORK' || error.message?.includes('Network Error')) {
      console.error('Network Error Details:', {
        url: error.config?.url,
        baseURL: error.config?.baseURL,
        message: 'Cannot connect to server. Is the server running?'
      });
    }
    
    return Promise.reject(error);
  }
);

// Types
export interface Assignment {
  id: number;
  filename: string;
  file_path?: string;
  file_size: number;
  uploaded_at: string;
  status: 'uploaded' | 'processing' | 'completed' | 'error';
  batch_id?: number | null;
  extracted_text?: string | null; // Only returned by endpoints that explicitly need extracted text.
}

export interface Batch {
  id: number;
  name: string;
  description?: string | null;
  created_at: string;
  assignment_count?: number;
}

export interface BatchSummaryScript {
  assignment_id: number;
  filename: string;
  student_name: string;
  status: 'marked' | 'failed' | 'processing' | 'unmarked';
  score: number | null;
  total_points: number | null;
  percent: number | null;
  rubric_name: string | null;
  marked_at: string | null;
  failure_reason: string | null;
}

export interface BatchSummary {
  success: boolean;
  batch: { id: number; name: string };
  counts: { total: number; marked: number; failed: number; processing: number; unmarked: number };
  stats: {
    average_score: number | null;
    average_percent: number | null;
    median_score: number | null;
    highest_score: number | null;
    lowest_score: number | null;
  };
  scripts: BatchSummaryScript[];
}

export interface MarkingJob {
  id: number;
  batch_id: number;
  rubric_id: number;
  user_id: number;
  status: 'scheduled' | 'submitted' | 'running' | 'finalizing' | 'completed' | 'completed_with_errors' | 'failed';
  provider?: string;
  processing_mode?: string;
  scheduled_for?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  request_count?: number;
  retry_count?: number;
  max_retries?: number;
  next_retry_at?: string | null;
  last_status_at?: string | null;
  total_count: number;
  processed_count: number;
  success_count: number;
  failed_count: number;
  openai_batch_id?: string | null;
  last_error?: string | null;
  created_at: string;
  batch_name?: string;
  rubric_name?: string;
}

export interface BatchJobHealthSummary {
  total_jobs: number;
  scheduled_jobs: number;
  submitted_jobs: number;
  running_jobs: number;
  finalizing_jobs: number;
  completed_jobs: number;
  completed_with_errors_jobs: number;
  failed_jobs: number;
  retried_jobs: number;
}

export interface BatchJobHealthItem {
  id: number;
  status: string;
  retry_count?: number;
  max_retries?: number;
  last_error?: string | null;
  created_at?: string;
  started_at?: string | null;
  completed_at?: string | null;
  last_status_at?: string | null;
  next_retry_at?: string | null;
  batch_id: number;
  batch_name?: string;
  user_id: number;
  owner_email?: string;
}

export interface BatchJobsHealthResponse {
  success: boolean;
  status: 'healthy' | 'degraded';
  scope: 'all' | 'own';
  stuck_threshold_minutes: number;
  summary: BatchJobHealthSummary;
  stuck_jobs: BatchJobHealthItem[];
  retrying_jobs: BatchJobHealthItem[];
  recent_failures: BatchJobHealthItem[];
}

export interface RubricCriterion {
  name: string;
  max_points: number;
  description: string;
}

// 'script': mark each script against the whole rubric. 'question': mark each question across all scripts.
export type MarkingOrder = 'script' | 'question';

export interface Rubric {
  id: number;
  name: string;
  criteria: RubricCriterion[];
  total_points: number;
  rubric_type?: 'rubric' | 'answer_key';
  created_at: string;
}

export interface MarkingScore {
  criterion_name: string;
  points_awarded: number;
  max_points: number;
  rubric_basis?: string; // which rubric descriptor/level drove this score
  feedback: string;
  confidence?: number; // 0-100 confidence level for this criterion
  feedback_edited?: boolean; // changed by the lecturer after marking
}

export interface Correction {
  type: 'correction' | 'suggestion';
  criterion_name: string;
  location: string;
  issue: string;
  correction: string;
  reason: string;
}

export interface LanguageError {
  location: string;
  error_text: string;
  error_type: 'grammar' | 'spelling' | 'reference' | 'punctuation' | 'style';
  correction: string;
  explanation: string;
}

/** A detailed review comment on a treatise, thesis or dissertation, tied to where the change is needed. */
export interface ReviewComment {
  id: number;
  section: string | null;
  page?: number | null;
  quote: string | null;
  comment: string;
  category: string;
  severity: 'major' | 'minor';
  criterion: string | null;
  edited?: boolean;
}

/** A lecturer chat answer; context says whether the whole document or excerpts were used. */
export interface DocumentChatReply {
  answer: string;
  context: { mode: 'full' | 'excerpts'; passages: number | null };
  revision_number?: number;
}

export interface MarkingResult {
  id: number;
  assignment_id: number;
  rubric_id: number;
  student_name?: string;
  scores: MarkingScore[];
  feedback: string;
  total_score: number;
  marked_at: string;
  filename?: string;
  rubric_name?: string;
  max_points?: number;
  overall_confidence?: number; // 0-100 overall confidence in the assessment
  confidence_level?: 'low' | 'medium' | 'high'; // Categorized confidence level
  needs_review?: boolean; // Flag indicating if human review is recommended
  min_criterion_confidence?: number; // Minimum confidence across all criteria
  has_low_criterion_confidence?: boolean; // Flag if any criterion has low confidence
  handwriting_recognition_confidence?: number | null; // 0-100 for handwritten/image submissions: how legible the handwriting was
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  total_tokens?: number | null;
  estimated_cost_usd?: number | null;
  corrections?: Correction[]; // Array of corrections and suggestions with location information
  language_errors?: LanguageError[]; // Array of grammar, spelling, and reference errors
  review_comments?: ReviewComment[] | null; // Treatise, thesis or dissertation: comments tied to locations
  chapter_assessment?: ChapterAssessment | null; // Long thesis marked chapter by chapter
  feedback_type?: 'standard' | 'prescriptive' | 'reflective' | 'critical' | 'genie';
  feedback_verbosity?: 'brief' | 'standard' | 'comprehensive';
  prescriptive_table?: Array<{ criterion: string; issue: string; location: string; fix: string; priority: string }>;
  reflective_questions?: Array<{ criterion: string; question: string }>;
  critical_table?: Array<{ criterion: string; weakness: string; impact: string; evidence: string; severity: string }>;
  genie_output?: Array<{ criterion: string; original_excerpt: string; corrected_version: string; changes_made: string }>;
  improvement_forecast?: string | null;
  comparative_insight?: string | null;
  criterion_feedback_types?: Record<string, string> | null;
  flagged_for_moderation?: boolean;
  moderation_reason?: string | null;
  moderation_updated_by?: number | null;
  moderation_updated_by_name?: string | null;
  moderation_updated_by_email?: string | null;
  moderation_updated_at?: string | null;
  custom_feedback?: string | null;
  override_total_score?: number | null;
  effective_feedback?: string;
  effective_total_score?: number;
  folder_name?: string | null;
  review_status?: 'none' | 'queued' | 'reviewed';
  review_reasons?: string[];
  custom_name?: string | null;
}

export interface FeatureFlags {
  assessment_creation?: boolean;
  content_creation?: boolean;
  download_results?: boolean;
  feedback_video?: boolean;
}

export interface LecturerPerformance {
  lecturer_id: number;
  lecturer_name: string;
  lecturer_email: string;
  organisation_name?: string | null;
  total_results: number;
  assignments_marked: number;
  average_score: number;
  average_percentage: number;
  review_queue_count: number;
  active_days: number;
  last_marked_at?: string | null;
}

export interface StudentPerformance {
  student_key: string;
  student_name: string;
  total_results: number;
  lecturers_involved: number;
  average_score: number;
  average_percentage: number;
  min_percentage: number;
  max_percentage: number;
  pass_rate: number;
  last_marked_at?: string | null;
}

export interface ManagementPerformanceSummary {
  total_results: number;
  lecturer_count: number;
  student_count: number;
  average_percentage: number;
  reviewed_or_flagged_results: number;
}

export interface ManagementPerformanceResponse {
  success: boolean;
  summary: ManagementPerformanceSummary;
  lecturer_performance: LecturerPerformance[];
  student_performance: StudentPerformance[];
}

export interface Organisation {
  id: number;
  name: string;
  features?: FeatureFlags;
  created_at?: string;
}

export interface Department {
  id: number;
  name: string;
  organisation_id: number;
  organisation_name?: string;
  created_at?: string;
}

// Upload API
export const uploadAPI = {
  uploadSingle: (file: File, batch_id?: number) => {
    const formData = new FormData();
    formData.append('pdf', file);
    if (batch_id) formData.append('batch_id', String(batch_id));
    return api.post('/upload/single', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
  },

  uploadMultiple: (files: File[], batch_id?: number) => {
    const formData = new FormData();
    files.forEach((file) => {
      formData.append('pdfs', file);
    });
    if (batch_id) formData.append('batch_id', String(batch_id));
    return api.post('/upload/multiple', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
  },

  getAssignments: () => api.get('/upload'),
  deleteAssignment: (id: number) => api.delete(`/upload/${id}`),
  
  uploadZip: (file: File, batch_id?: number) => {
    const formData = new FormData();
    formData.append('zip', file);
    if (batch_id) formData.append('batch_id', String(batch_id));
    return api.post('/upload/zip', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
  },
};

// Rubrics API
export const rubricsAPI = {
  createRubric: (rubric: Omit<Rubric, 'id' | 'created_at'>) =>
    api.post('/rubrics', rubric),
  getRubrics: () => api.get('/rubrics'),
  getRubric: (id: number) => api.get(`/rubrics/${id}`),
  updateRubric: (id: number, rubric: Omit<Rubric, 'id' | 'created_at'>) =>
    api.put(`/rubrics/${id}`, rubric),
  deleteRubric: (id: number) => api.delete(`/rubrics/${id}`),
};

// Marking API
export type MarkingOutputType = 'annotate' | 'report' | 'word_comments';
export type MarkingAssessmentType = 'assignment' | 'test' | 'exam' | 'code' | 'project_proposal' | 'treatise' | 'thesis';

// Marking runs as a background job on the server (a long document or batch takes longer than
// the web proxy waits). This starts the job and polls until it finishes, then resolves with the
// same { data, status } as a direct request, or rejects like axios does: an error with
// `response.status` / `response.data` for a failed marking, or code ERR_CANCELED when the
// signal aborts (the server is told to stop).
const MARKING_POLL_MS = 3000;
const MARKING_MAX_POLL_FAILURES = 10;

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
});

const canceledError = () => Object.assign(new Error('Marking was cancelled'), { name: 'CanceledError', code: 'ERR_CANCELED' });

export async function runMarkingJob(kind: 'single' | 'multiple', data: Record<string, unknown>, signal?: AbortSignal, pollMs = MARKING_POLL_MS) {
  if (signal?.aborted) throw canceledError();
  const started = await api.post<{ job_id: string }>('/mark/jobs', { kind, ...data }, { signal });
  const jobId = started.data.job_id;
  let pollFailures = 0;
  for (;;) {
    if (signal?.aborted) {
      api.post(`/mark/jobs/${jobId}/cancel`).catch(() => { /* best effort */ });
      throw canceledError();
    }
    await sleep(pollMs, signal);
    if (signal?.aborted) continue;
    let job: { status: string; http_status: number | null; response: any; error_message: string | null };
    try {
      job = (await api.get(`/mark/jobs/${jobId}`)).data;
      pollFailures = 0;
    } catch (error: any) {
      // A brief network or proxy hiccup should not lose a marking that is still running.
      if (error?.response?.status === 404 || ++pollFailures > MARKING_MAX_POLL_FAILURES) throw error;
      continue;
    }
    if (job.status === 'processing') continue;
    const status = job.http_status ?? (job.status === 'completed' ? 200 : 500);
    const body = job.response ?? { error: job.error_message || 'Marking failed' };
    if (job.status === 'completed') return { data: body, status };
    if (job.status === 'cancelled') throw Object.assign(canceledError(), { response: { status: 499, data: body } });
    throw Object.assign(new Error(job.error_message || body?.error || 'Marking failed'), {
      isAxiosError: true,
      response: { status, data: body }
    });
  }
}

export const markingAPI = {
  markSingle: (data: {
    assignment_id: number;
    rubric_id: number;
    student_name?: string;
    output_type?: MarkingOutputType;
    assessment_type?: MarkingAssessmentType;
    level?: string;
    provider?: 'openai' | 'anthropic';
    strictness_level?: 'very_strict' | 'strict' | 'moderate' | 'lenient';
    mark_as_image?: boolean;
    feedback_type?: 'standard' | 'prescriptive' | 'reflective' | 'critical' | 'genie';
    feedback_verbosity?: 'brief' | 'standard' | 'comprehensive';
    criterion_feedback_types?: Record<string, string> | null;
  }, signal?: AbortSignal) => runMarkingJob('single', data, signal),

  markMultiple: (data: {
    assignment_ids: number[];
    rubric_id: number;
    student_names?: (string | null)[];
    output_type?: MarkingOutputType;
    assessment_type?: MarkingAssessmentType;
    level?: string;
    provider?: 'openai' | 'anthropic';
    strictness_level?: 'very_strict' | 'strict' | 'moderate' | 'lenient';
    mark_as_image?: boolean;
    feedback_type?: 'standard' | 'prescriptive' | 'reflective' | 'critical' | 'genie';
    feedback_verbosity?: 'brief' | 'standard' | 'comprehensive';
    criterion_feedback_types?: Record<string, string> | null;
    marking_order?: MarkingOrder;
  }, signal?: AbortSignal) => runMarkingJob('multiple', data, signal),

  markManual: (data: {
    assignment_id: number;
    rubric_id: number;
    student_name: string;
    scores: MarkingScore[];
    overall_feedback?: string;
  }) => api.post('/mark/manual', data),

  getRubric: (id: number) => api.get(`/mark/rubric/${id}`),
};

// Results API
export const resultsAPI = {
  getResults: () => api.get('/results'),
  getReviewQueue: () => api.get('/results/review-queue'),
  getResult: (id: number) => api.get(`/results/${id}`),
  getResultsByAssignment: (assignmentId: number) =>
    api.get(`/results/assignment/${assignmentId}`),
  getResultsByRubric: (rubricId: number) =>
    api.get(`/results/rubric/${rubricId}`),
  exportCSV: () => api.get('/results/export/csv', { responseType: 'blob' }),
  getStats: () => api.get('/results/stats/overview'),
  deleteResult: (id: number) => api.delete(`/results/${id}`),
  deleteAllResults: () => api.delete('/results'),
  downloadAll: () => api.get('/results/download/all', { responseType: 'blob' }),
  downloadCSV: () => api.get('/results/download/csv', { responseType: 'blob' }),
  getAnnotatedPDF: (resultId: number) => api.get(`/results/annotated-pdf/${resultId}`, { responseType: 'blob' }),
  getCommentedDocx: (resultId: number) => api.get(`/results/commented-docx/${resultId}`, { responseType: 'blob' }),
  getOriginalDocument: (resultId: number) => api.get(`/results/original/${resultId}`, { responseType: 'blob' }),
  // Preview pane: a PDF, or JSON { kind: 'text', text } for other documents (both as a blob).
  getPreview: (resultId: number) => api.get<Blob>(`/results/preview/${resultId}`, { responseType: 'blob' }),
  getAnalyticsOverview: () => api.get('/results/analytics/overview'),
  getManagementPerformance: () => api.get<ManagementPerformanceResponse>('/results/analytics/management-performance'),
  getCriteriaAnalytics: (rubricId: number) => api.get(`/results/analytics/criteria/${rubricId}`),
  getCommonIssues: () => api.get('/results/analytics/common-issues'),
  getMarkingHistory: (assignmentId: number) => api.get(`/mark/history/${assignmentId}`),
  restoreMarkingVersion: (resultId: number) => api.post(`/mark/history/${resultId}/restore`),
  compareMarkingVersions: (resultId1: number, resultId2: number) => api.get(`/mark/history/compare/${resultId1}/${resultId2}`),
  createFeedbackVideo: (resultId: number) => api.post(`/results/feedback-video/${resultId}`),
  getFeedbackVideoStatus: (resultId: number) => api.get(`/results/feedback-video/${resultId}/status`),
  getFeedbackVideoContent: (resultId: number) => api.get(`/results/feedback-video/${resultId}/content`, { responseType: 'blob' }),
  setModerationFlag: (id: number, data: { flagged: boolean; moderation_reason?: string }) =>
    api.post(`/results/${id}/moderation-flag`, data),
  // Edit generated comments: detailed review comments (whole list) and/or criterion feedback text.
  saveComments: (id: number, data: { review_comments?: Partial<ReviewComment>[]; criterion_feedback?: Record<string, string> }) =>
    api.put<{ success: boolean; scores: MarkingResult['scores']; review_comments: ReviewComment[] | null; outputs: Record<string, string> }>(`/results/${id}/comments`, data),
  saveLecturerOverride: (id: number, data: { custom_feedback?: string | null; override_total_score?: number | null; moderation_reason?: string | null }) =>
    api.put(`/results/${id}/lecturer-override`, data),
  chat: (id: number, data: { question: string; history?: Array<{ role: string; content: string }> }) =>
    api.post<{ answer: string }>(`/results/${id}/chat`, data),
  // Lecturers: questions answered from the marked document itself and its marking.
  documentChat: (id: number, data: { question: string; history?: Array<{ role: string; content: string }> }) =>
    api.post<DocumentChatReply>(`/results/${id}/document-chat`, data),
  renameResult: (id: number, name: string) =>
    api.put<{ success: boolean; custom_name: string | null }>(`/results/${id}/rename`, { name }),
};

export interface SystemHealthCheck {
  ok: boolean;
  [key: string]: any;
}

export interface SystemHealthResponse {
  success: boolean;
  status: 'healthy' | 'degraded' | 'unhealthy';
  warnings: string[];
  checks: Record<string, SystemHealthCheck>;
}

export const systemAPI = {
  getHealth: () => api.get<SystemHealthResponse>('/system/health'),
};

// Reports API
export const reportsAPI = {
  generatePDF: (resultId: number) => 
    api.get(`/reports/pdf/${resultId}`, { responseType: 'blob' }),
  generateBatchPDF: (resultIds: number[]) => 
    api.post('/reports/pdf/batch', { resultIds }, { responseType: 'blob' }),
  listReports: () => api.get('/reports/list'),
  cleanupReports: (maxAge?: number) => api.post('/reports/cleanup', { maxAge }),
};

// Training API
export interface TrainingStats {
  total_results: number;
  unique_assignments: number;
  unique_rubrics: number;
  unique_strictness_levels: number;
  unique_providers: number;
  avg_score: number;
  min_score: number;
  max_score: number;
}

export interface TrainingFile {
  filename: string;
  size: number;
  size_mb: string;
  created: string;
  modified: string;
  format: 'json' | 'jsonl' | 'unknown';
}

export const trainingAPI = {
  getStats: () => api.get('/training/stats'),
  getFiles: () => api.get('/training/files'),
  exportData: (
    format: 'json' | 'openai' | 'anthropic',
    data: {
      includeText?: boolean;
      onlyCurrentVersions?: boolean;
      minScoreCount?: number;
      strictnessLevels?: string[] | null;
      providers?: string[] | null;
    }
  ) => api.post(`/training/export/${format}`, data),
  downloadFile: (filename: string) =>
    api.get(`/training/download/${encodeURIComponent(filename)}`, { responseType: 'blob' }),
  deleteFile: (filename: string) => api.delete(`/training/files/${encodeURIComponent(filename)}`),
};

// MCQ API
export const mcqAPI = {
  process: (data: {
    answer_key: Record<string, string>;
    assignment_ids: number[];
    student_names: (string | null)[];
  }) => api.post('/mcq/process', data),
};

// Rubric Generator API
export const rubricGeneratorAPI = {
  generateFromPDF: (data: {
    assignment_id: number;
    rubric_name?: string;
    rubric_type?: 'auto' | 'rubric' | 'answer_key' | 'memorandum';
  }) => api.post('/rubric-generator/from-pdf', data),
  
  saveGenerated: (data: {
    name: string;
    criteria: RubricCriterion[];
    total_points: number;
    rubric_type?: 'rubric' | 'answer_key';
  }) => api.post('/rubric-generator/save', data),
};

// Batches API
export const batchesAPI = {
  getBatches: () => api.get('/batches'),
  getBatch: (id: number) => api.get(`/batches/${id}`),
  getBatchSummary: (id: number) => api.get<BatchSummary>(`/batches/${id}/summary`),
  createBatch: (data: { name: string; description?: string }) => api.post('/batches', data),
  updateBatch: (id: number, data: { name: string; description?: string }) => api.put(`/batches/${id}`, data),
  deleteBatch: (id: number) => api.delete(`/batches/${id}`),
  assignToBatch: (id: number, assignment_ids: number[]) => api.post(`/batches/${id}/assign`, { assignment_ids }),
  unassignFromBatch: (id: number, assignment_ids: number[]) => api.post(`/batches/${id}/unassign`, { assignment_ids }),
  scheduleMarking: (id: number, data: { rubric_id: number; scheduled_for?: string; strictness_level?: string; feedback_type?: string; feedback_verbosity?: string }) =>
    api.post(`/batches/${id}/schedule-marking`, data),
  getAllJobs: () => api.get('/batches/jobs/all'),
  getJobsHealth: () => api.get<BatchJobsHealthResponse>('/batches/jobs/health'),
  runJobNow: (jobId: number) => api.post(`/batches/jobs/${jobId}/run-now`),
  retryJob: (jobId: number) => api.post(`/batches/jobs/${jobId}/retry`),
};

// Assessments API
export type AssessmentQuestionType = 'essay' | 'multiple_choice' | 'short_answer' | 'problem' | 'mix_and_match';
export interface AssessmentQuestion {
  number: number;
  source_index?: number; // position in the published assessment (monitored attempts may shuffle)
  type: AssessmentQuestionType;
  question: string;
  points: number;
  options?: string[]; // MCQ: choice texts
  correct_answer?: string; // MCQ: e.g. "A" or "1"
  left_column?: string[]; // mix_and_match
  right_column?: string[];
  correct_pairings?: { left_index: number; right_index: number }[] | string[];
  hints?: string[];
  related_criteria?: string[];
}

export interface SuggestedRubricCriterion {
  name: string;
  max_points: number;
  description: string;
}

// ---------------------------------------------------------------------------
// Exam integrity (monitored assessments)
// ---------------------------------------------------------------------------

export type IntegrityPreset = 'quiz' | 'test' | 'exam' | 'custom';

export interface IntegritySettings {
  enabled: true;
  preset: IntegrityPreset;
  require_fullscreen: boolean;
  hide_questions_on_leave: boolean;
  copy_paste: 'log' | 'block';
  right_click: 'log' | 'block';
  screenshots: 'log' | 'block';
  shuffle_questions: boolean;
  /** Short on-screen warnings to the student when a monitored action is recorded (default on). */
  warn_students?: boolean;
  webcam: 'off' | 'snapshots' | 'video';
  webcam_required: boolean;
  allowed_ip_ranges: string[];
}

export type IntegritySettingsInput = Partial<Omit<IntegritySettings, 'enabled'>> & { enabled: boolean };

export type IntegrityEventType =
  | 'focus_lost'
  | 'fullscreen_exit'
  | 'fullscreen_unsupported'
  | 'paste'
  | 'copy'
  | 'cut'
  | 'context_menu'
  | 'text_burst'
  | 'print_attempt'
  | 'extension_injected'
  | 'second_tab'
  | 'screenshot_key'
  | 'webcam_unavailable'
  | 'webcam_stopped';

export interface IntegrityClientEvent {
  type: IntegrityEventType;
  client_time: number;
  question_number?: number | null;
  duration_ms?: number;
  chars?: number;
  blocked?: boolean;
  source?: 'drop';
  signature?: string;
  combo?: string;
}

export type IntegrityStatus = 'clean' | 'review_suggested' | 'review_needed';

export interface IntegritySummary {
  score: number;
  status: IntegrityStatus;
  reasons: { code: string; weight: number; text: string }[];
  counts: Record<string, number>;
}

export interface IntegrityAttempt {
  id: number;
  student_user_id: number;
  student_name: string;
  student_email: string | null;
  status: 'in_progress' | 'submitted' | 'exited';
  exit_reason: string | null;
  started_at: string;
  last_seen_at: string | null;
  ended_at: string | null;
  integrity_score: number;
  integrity_status: IntegrityStatus;
  summary: IntegritySummary | null;
  ip_addresses: { ip: string; first_seen: string; last_seen: string }[];
  user_agent: string | null;
  submission_code: string | null;
  shared_ip_with?: string[];
  media_count?: number;
}

// Organisation webcam policy (POPIA): off until management accepts every acknowledgement.
export interface WebcamPolicy {
  allowed: boolean;
  allow_video: boolean;
  retention_days: number;
  accepted_by: { id: number; name: string } | null;
  accepted_at: string | null;
}

export interface WebcamMediaItem {
  id: number;
  kind: 'snapshot' | 'video';
  reason: 'interval' | 'flag';
  mime_type: string;
  bytes: number;
  client_time: number | null;
  created_at: string;
  expires_at: string | null;
}

export interface IntegrityEvent {
  id: number;
  type: string;
  severity: 'info' | 'notice' | 'flag';
  question_number: number | null;
  duration_ms: number | null;
  details: Record<string, any>;
  ip_address: string | null;
  client_time: number | null;
  created_at: string;
}

export interface IntegritySaveImpact {
  was_monitored: boolean;
  now_monitored: boolean;
  in_progress_attempts: number;
  submissions: number;
}

// A course's monitoring rule, set by management.
export interface CourseIntegrityPolicy {
  settings: IntegritySettings;
  required: boolean;
}

export interface CourseIntegrityRuleItem {
  id: number;
  name: string;
  code: string | null;
  organisation_name?: string | null; // shown to the super admin, who sees every organisation
  policy: CourseIntegrityPolicy | null;
  assessment_count: number;
  unmonitored_count: number;
}

export interface MonitoredAssessmentItem {
  id: number;
  code: string;
  title: string;
  created_at: string;
  owner_name: string | null;
  settings: IntegritySettings | null;
  attempts: { total: number; in_progress: number; submitted: number; exited: number; review_suggested: number; review_needed: number };
}

export const integrityAPI = {
  start: (code: string, sessionId: string) =>
    api.post<{
      success: boolean;
      attempt: { token: string; status: string; started_at: string };
      settings: IntegritySettings;
      assessment: GeneratedAssessment;
      draft_answers: Record<string, string>;
    }>('/assessments/attempts/start', { code, session_id: sessionId }),
  sendEvents: (token: string, data: { session_id: string; events: IntegrityClientEvent[]; answers?: Record<number, string>; away?: boolean }) =>
    api.post(`/assessments/attempts/session/${token}/events`, data),
  submit: (token: string, data: { session_id: string; events: IntegrityClientEvent[]; answers: { question_number: number; value: string }[] }) =>
    api.post(`/assessments/attempts/session/${token}/submit`, data),
  exit: (token: string, data: { session_id: string; events: IntegrityClientEvent[]; answers?: Record<number, string> }) =>
    api.post(`/assessments/attempts/session/${token}/exit`, data),
  listMonitored: () =>
    api.get<{ success: boolean; items: MonitoredAssessmentItem[]; presets: Record<string, Omit<IntegritySettings, 'enabled' | 'preset' | 'allowed_ip_ranges'>> }>('/assessments/attempts/monitored'),
  getReport: (publishedId: number) =>
    api.get<{ success: boolean; assessment: { id: number; code: string; title: string }; settings: IntegritySettings | null; attempts: IntegrityAttempt[] }>(`/assessments/attempts/assessment/${publishedId}`),
  getAttempt: (attemptId: number) =>
    api.get<{ success: boolean; attempt: IntegrityAttempt; events: IntegrityEvent[] }>(`/assessments/attempts/attempt/${attemptId}`),
  // Preview pane for the submitted document (a PDF, or JSON text for other documents).
  previewAttemptDocument: (attemptId: number) =>
    api.get<Blob>(`/assessments/attempts/attempt/${attemptId}/document`, { responseType: 'blob' }),
  exportCsv: (publishedId: number) =>
    api.get(`/assessments/attempts/assessment/${publishedId}/export.csv`, { responseType: 'blob' }),
  updateSettings: (publishedId: number, settings: IntegritySettingsInput) =>
    api.put<{ success: boolean; settings: IntegritySettings | null; impact?: IntegritySaveImpact }>(`/assessments/attempts/assessment/${publishedId}/settings`, { settings }),
  listCourseRules: () =>
    api.get<{ success: boolean; courses: CourseIntegrityRuleItem[] }>('/assessments/attempts/course-rules'),
  saveCourseRule: (courseId: number, data: { settings: IntegritySettingsInput; required: boolean; apply_to_existing?: boolean }) =>
    api.put<{ success: boolean; policy: CourseIntegrityPolicy | null; applied_to_existing: number }>(`/assessments/attempts/course-rules/${courseId}`, data),
  // published_id: the policy of the organisation owning that assessment; organisation_id: super admin only.
  getWebcamPolicy: (params?: { published_id?: number; organisation_id?: number }) =>
    api.get<{
      success: boolean;
      organisation_id: number | null;
      policy: WebcamPolicy;
      acknowledgements: string[];
      organisations?: { id: number; name: string }[];
    }>('/assessments/attempts/webcam-policy', { params }),
  saveWebcamPolicy: (data: { organisation_id?: number | null; allowed: boolean; allow_video: boolean; retention_days: number; acknowledgements: Record<string, boolean> }) =>
    api.put<{ success: boolean; policy: WebcamPolicy }>('/assessments/attempts/webcam-policy', data),
  uploadWebcamMedia: (token: string, kind: 'snapshot' | 'video', reason: 'interval' | 'flag', blob: Blob) =>
    api.post(`/assessments/attempts/session/${token}/media`, blob, {
      params: { kind, reason, client_time: Date.now() },
      headers: { 'Content-Type': kind === 'video' ? 'video/webm' : 'image/jpeg' }
    }),
  listAttemptMedia: (attemptId: number) =>
    api.get<{ success: boolean; media: WebcamMediaItem[] }>(`/assessments/attempts/attempt/${attemptId}/media`),
  getMediaFile: (mediaId: number) =>
    api.get(`/assessments/attempts/media/${mediaId}`, { responseType: 'blob' }),
  deleteAttemptMedia: (attemptId: number) =>
    api.delete<{ success: boolean; deleted: number }>(`/assessments/attempts/attempt/${attemptId}/media`),
  getCourseRule: (courseId: number) =>
    api.get<{ success: boolean; policy: CourseIntegrityPolicy | null }>(`/assessments/attempts/course-rules/${courseId}`),
  reopenAttempt: (attemptId: number) =>
    api.post(`/assessments/attempts/attempt/${attemptId}/reopen`),
  getPresets: () =>
    api.get<{ success: boolean; presets: Record<string, Omit<IntegritySettings, 'enabled' | 'preset' | 'allowed_ip_ranges'>> }>('/assessments/attempts/presets'),
  // Staff preview of the student view: nothing is recorded.
  preview: (code: string) =>
    api.get<{ success: boolean; settings: IntegritySettings | null; assessment: GeneratedAssessment }>(`/assessments/attempts/preview/${encodeURIComponent(code)}`),
};

export interface GeneratedAssessment {
  title: string;
  topic: string;
  difficulty_level: string;
  assessment_type: string;
  instructions: string;
  questions: AssessmentQuestion[];
  total_points: number;
  estimated_time: string;
  suggested_rubric_criteria?: SuggestedRubricCriterion[];
  rubric_alignment?: string; // Explanation of how assessment aligns with rubric
}

export interface PracticalProcedureStep {
  step: number;
  title: string;
  instructions: string;
  expected_outcome?: string;
  teacher_notes?: string;
  code_example?: {
    language: string;
    code: string;
    explanation?: string;
  };
}

export interface PracticalAssessmentCriterion {
  name: string;
  description: string;
  max_points: number;
}

export interface PracticalCodeExample {
  title: string;
  language: string;
  code: string;
  explanation?: string;
}

export interface GeneratedPractical {
  title: string;
  topic: string;
  practical_type: string;
  mode: 'guide' | 'assessment';
  delivery_mode?: 'computer_based' | 'hands_on';
  digital_environment?: string[];
  estimated_duration_minutes: number;
  overview: string;
  learning_objectives: string[];
  materials: string[];
  safety_notes: string[];
  preparation_checklist: string[];
  procedure_steps: PracticalProcedureStep[];
  code_examples?: PracticalCodeExample[];
  reflection_questions: string[];
  optional_assessment: null | {
    submission_instructions: string;
    evidence_requirements: string[];
    rubric_criteria: PracticalAssessmentCriterion[];
    total_points: number;
  };
}

export interface PublishedAssessmentItem {
  id: number;
  code: string;
  title: string;
  link: string;
  created_at: string;
  batch_id?: number | null;
}

export interface AssessmentHistoryItem {
  id: number;
  title: string;
  assessment: GeneratedAssessment;
  input?: any;
  generation_trace?: GenerationTrace | null;
  created_at: string;
}

export interface GenerationTrace {
  prompt_registry_id: number;
  generation_type: string;
  prompt_key: string;
  prompt_version: number;
  provider?: string | null;
  model?: string | null;
  temperature?: number | null;
  max_tokens?: number | null;
  source?: 'global' | 'user' | string;
}

export interface AssessmentSubmissionResult {
  total_score: number;
  feedback?: string;
  scores?: any[];
  marked_at?: string | null;
}

export interface AssessmentSubmissionStatus {
  submission_code: string;
  student_name: string;
  status: 'queued' | 'processing' | 'completed' | 'failed';
  submitted_at: string;
  completed_at?: string | null;
  failure_reason?: string | null;
  result?: AssessmentSubmissionResult | null;
}

export interface SubmissionIdentityHealthSummary {
  total_submissions: number;
  resolved_submissions: number;
  unresolved_submissions: number;
  potential_backfill_matches: number;
}

export interface SubmissionIdentityHealthSample {
  id: number;
  submission_code: string;
  student_name: string;
  status: string;
  submitted_at: string;
  assessment_code: string;
  lecturer_user_id: number;
  potential_match: boolean;
}

export interface SubmissionIdentityHealthResponse {
  success: boolean;
  summary: SubmissionIdentityHealthSummary;
  unresolved_samples: SubmissionIdentityHealthSample[];
}

export interface SubmissionIdentityBackfillResponse {
  success: boolean;
  updated_submissions: number;
}

export interface SubmissionIdentityConflictCandidate {
  id: number;
  name: string;
  email: string | null;
  module_id: number;
  module_name: string | null;
  match_reason: 'name' | 'email' | 'email_local' | 'heuristic' | string;
}

export interface SubmissionIdentityConflictItem {
  id: number;
  submission_code: string;
  student_name: string;
  status: string;
  submitted_at: string;
  assessment_code: string;
  lecturer: {
    id: number;
    name: string;
    email: string | null;
  };
  candidate_count: number;
  candidates: SubmissionIdentityConflictCandidate[];
}

export interface SubmissionIdentityConflictSummary {
  unresolved_submissions: number;
  single_candidate_submissions: number;
  multi_candidate_submissions: number;
  no_candidate_submissions: number;
}

export interface SubmissionIdentityConflictResponse {
  success: boolean;
  summary: SubmissionIdentityConflictSummary;
  items: SubmissionIdentityConflictItem[];
}

export interface SubmissionIdentityResolveResponse {
  success: boolean;
  item: {
    id: number;
    submission_code: string;
    student_name: string;
    status: string;
    submitted_at: string;
    student_user_id: number;
    resolved_student_name: string | null;
    resolved_student_email: string | null;
  };
}

export const assessmentsAPI = {
  generate: (data: {
    rubric_id?: number; // optional when custom_topics is provided
    custom_topics?: string; // topic list (one per line or comma-separated)
    level?: string | null; // e.g. Grade 10, Undergraduate
    difficulty_level?: 'beginner' | 'moderate' | 'advanced';
    question_count?: number;
    assessment_type?: 'assignment' | 'exam' | 'quiz' | 'essay';
    use_existing_patterns?: boolean;
    topic?: string | null;
    question_types?: ('mcq' | 'essay' | 'short_answer' | 'mix_and_match' | 'mix')[];
    content_id?: number;
  }) => api.post<{ success: boolean; assessment: GeneratedAssessment; generation_trace?: GenerationTrace | null }>('/assessments/generate', data),
  generatePractical: (data: {
    topic: string;
    level?: string | null;
    practical_type?: string;
    mode?: 'guide' | 'assessment';
    delivery_mode?: 'computer_based' | 'hands_on';
    include_code_examples?: boolean;
    programming_language?: string | null;
    platform_tools?: string[];
    include_detailed_instructions?: boolean;
    duration_minutes?: number;
    learning_objectives?: string[];
    required_materials?: string[];
    safety_focus?: string[];
  }) => api.post<{ success: boolean; practical: GeneratedPractical; input?: any }>('/assessments/generate-practical', data),
  getStats: () => api.get('/assessments/stats'),
  publish: (data: { assessment: GeneratedAssessment; rubric_id: number; module_id?: number; module_name?: string; course_id?: number | null; integrity_settings?: IntegritySettingsInput | null; replace_published_id?: number }) =>
    api.post('/assessments/publish', data),
  getByCode: (code: string) => api.get(`/assessments/take/${code}`),
  submit: (data: { code: string; student_name: string; answers: { question_number: number; value: string }[] }) =>
    api.post('/assessments/submit', data),
  getQuestionAudio: (code: string, questionIndex: number, voiceId = 'eve', language = 'en', attemptToken?: string | null, displayNumber?: number | null) =>
    api.get(`/assessments/audio/${code}/${questionIndex}`, {
      params: {
        voice_id: voiceId,
        language,
        ...(attemptToken ? { attempt: attemptToken } : {}),
        ...(displayNumber ? { display_number: displayNumber } : {})
      },
      responseType: 'blob'
    }),
  getSubmissionStatus: (submissionCode: string) => api.get(`/assessments/submission-status/${submissionCode}`),
  getSubmissionIdentityHealth: () =>
    api.get<SubmissionIdentityHealthResponse>('/assessments/admin/submission-identity-health'),
  runSubmissionIdentityBackfill: () =>
    api.post<SubmissionIdentityBackfillResponse>('/assessments/admin/submission-identity-backfill'),
  getSubmissionIdentityConflicts: (params?: { limit?: number }) =>
    api.get<SubmissionIdentityConflictResponse>('/assessments/submission-identity-conflicts', { params }),
  resolveSubmissionIdentityConflict: (submissionId: number, studentUserId: number) =>
    api.post<SubmissionIdentityResolveResponse>(
      `/assessments/submission-identity-conflicts/${submissionId}/resolve`,
      { student_user_id: studentUserId }
    ),
  /** Export as Moodle XML (includes answers). Returns blob. */
  exportMoodleXml: (assessment: GeneratedAssessment) =>
    api.post('/assessments/export/moodle-xml', { assessment }, { responseType: 'blob' }),
  /** Export as SCORM 1.2 ZIP (includes answer key). Returns blob. */
  exportScorm: (assessment: GeneratedAssessment) =>
    api.post('/assessments/export/scorm', { assessment }, { responseType: 'blob' }),
  /** List current user's published assessments (for reusability). */
  getPublished: () => api.get('/assessments/published'),
  /** Delete one published assessment owned by current user. */
  deletePublished: (id: number) => api.delete(`/assessments/published/${id}`),
  setPublishedCourse: (id: number, courseId: number | null) => api.put<{ success: boolean }>(`/assessments/published/${id}/course`, { course_id: courseId }),
  saveHistory: (data: { assessment: GeneratedAssessment; input?: any }) =>
    api.post<{ success: boolean; item: AssessmentHistoryItem }>('/assessments/history', data),
  getHistory: () => api.get<{ success: boolean; items: AssessmentHistoryItem[] }>('/assessments/history'),
  deleteHistoryItem: (id: number) => api.delete(`/assessments/history/${id}`),
  clearHistory: () => api.delete('/assessments/history'),
};

// Content generator API
export interface ContentSection {
  /** Assertion-evidence style: one complete sentence (main idea). */
  heading?: string;
  /** Legacy or fallback. */
  title?: string;
  /** One short supporting line for slides. */
  support?: string;
  body: string;
  raw_body?: string;
  body_html?: string;
  background_image_url?: string;
  visuals?: ContentVisual[];
  mascot?: ContentMascot | null;
}
export interface ContentVisual {
  kind: 'image' | 'illustration' | 'video';
  title?: string;
  alt_text?: string;
  prompt?: string;
  image_url?: string;
  // Only set when kind === 'video' — references a video_generations row,
  // streamed via videoGenAPI.getVideoBlob rather than image_url.
  video_generation_id?: number;
}
export interface ContentMascot {
  title?: string;
  alt_text?: string;
  prompt?: string;
  image_url?: string;
}
export interface ContentQuizQuestion {
  number: number;
  type: string;
  question: string;
  points?: number;
  options?: string[];
  correct_answer?: string;
}
export interface GeneratedContent {
  title: string;
  instructions?: string;
  sections: ContentSection[];
  quiz?: { questions: ContentQuizQuestion[]; total_points?: number };
  tts_enabled?: boolean;
  template_id?: string;
  template_name?: string;
  template_images?: string[];
  theme?: {
    font_family?: string;
    bg_color?: string;
    surface_color?: string;
    heading_color?: string;
    text_color?: string;
    accent_color?: string;
  };
}
export interface ContentTemplate {
  id: string;
  name: string;
  kind?: 'builtin' | 'uploaded';
  uploaded_template_id?: number;
  created_at?: string;
  images?: string[];
  theme: {
    font_family?: string;
    bg_color?: string;
    surface_color?: string;
    heading_color?: string;
    text_color?: string;
    accent_color?: string;
  };
}
export interface ContentHistoryItem {
  id: number;
  title: string;
  content?: GeneratedContent | null;
  input?: any;
  generation_trace?: GenerationTrace | null;
  created_at: string;
}
export interface PublishedContentItem {
  id: number;
  code: string;
  title: string;
  sections?: Array<{ index: number; heading: string; preview: string }>;
  content?: GeneratedContent;
  rubric_id?: number | null;
  created_at: string;
  course_id?: number | null;
  course_name?: string | null;
}

export interface LearningModuleItem {
  id: number;
  module_id: number;
  item_type: 'content' | 'assessment';
  item_id: number;
  title: string;
  code: string;
  position: number;
  section_index: number; // -1 = whole item, 0+ = specific section
  created_at: string;
}

export interface LearningModuleStudent {
  id: number;
  name: string;
  email: string;
  created_at: string;
}

export interface LearningModule {
  id: number;
  name: string;
  created_at: string;
  course_id?: number | null;
  course_name?: string | null;
  items: LearningModuleItem[];
  students: LearningModuleStudent[];
}
export interface HomeworkHistoryItem {
  homework_module_id: number;
  homework_module_name: string;
  homework_created_at: string;
  source_module_id: number | null;
  source_module_name: string;
  student: {
    id: number | null;
    name: string;
    email: string | null;
  };
  workflow: {
    status: 'draft' | 'reviewed' | 'published';
    review_notes: string | null;
    reason_summary: string | null;
    reason_payload: {
      source_module_name?: string;
      student_label?: string;
      submissions_analyzed?: number;
      weak_areas?: HomeworkWeakArea[];
      feedback_themes?: string[];
      rubric_alignment?: string | null;
      rubric_criteria?: Array<{ name: string; max_points: number }>;
      generated_at?: string;
    } | null;
    reviewed_at: string | null;
    published_at: string | null;
    publish_blockers?: string[];
  };
  content: {
    id: number | null;
    title: string;
    code: string | null;
  } | null;
  assessment: {
    id: number | null;
    title: string;
    code: string | null;
  } | null;
}
export interface HomeworkWeakAreaOutcome {
  criterion_name: string;
  baseline_percent: number;
  current_percent: number | null;
  delta_percent: number | null;
  status: 'improved' | 'unchanged' | 'declined' | 'unknown';
}
export interface HomeworkOutcomeItem {
  homework_module_id: number;
  homework_module_name: string;
  homework_created_at: string | null;
  student: {
    id: number | null;
    name: string;
    email: string | null;
  };
  assessment: {
    id: number | null;
    title: string | null;
  };
  attempts_total: number;
  completed_attempts: number;
  latest_completed_at: string | null;
  latest_score_percent: number | null;
  weak_area_outcomes: HomeworkWeakAreaOutcome[];
  summary: {
    improved_count: number;
    declined_count: number;
    unchanged_count: number;
    impact_percent?: number | null;
    impact_status?: 'positive' | 'neutral' | 'negative' | 'unknown' | string;
    follow_up_recommended: boolean;
  };
}
export interface HomeworkTrendTimelineItem {
  homework_module_id: number;
  homework_module_name: string;
  homework_created_at: string | null;
  student: {
    id: number | null;
    name: string;
    email: string | null;
  };
  latest_score_percent: number | null;
  latest_completed_at: string | null;
  impact_percent: number | null;
  impact_status: 'positive' | 'neutral' | 'negative' | 'unknown' | string;
  improved_count: number;
  unchanged_count: number;
  declined_count: number;
  follow_up_recommended: boolean;
}
export interface HomeworkTrendStudentSummary {
  student: {
    id: number | null;
    name: string;
    email: string | null;
  };
  cycles: number;
  latest_score_percent: number | null;
  avg_score_percent: number | null;
  avg_impact_percent: number | null;
  improved_cycles: number;
  declined_cycles: number;
  latest_completed_at: string | null;
}
export interface PaginationMeta {
  total: number;
  limit: number;
  offset: number;
  returned: number;
  has_more: boolean;
}
export interface HomeworkTrendsResponse {
  success: boolean;
  summary: {
    total_cycles: number;
    student_count: number;
    improved_cycles: number;
    declined_cycles: number;
    avg_impact_percent: number | null;
  };
  students: HomeworkTrendStudentSummary[];
  timeline: HomeworkTrendTimelineItem[];
  pagination?: PaginationMeta;
}
export interface HomeworkReviewQueueItem {
  homework_module_id: number;
  homework_module_name: string;
  workflow_status: 'draft' | 'reviewed';
  student: {
    id: number | null;
    name: string;
    email: string | null;
  };
  updated_at: string | null;
  age_days: number;
  needs_reminder: boolean;
  blockers: string[];
}
export interface HomeworkReviewQueueResponse {
  success: boolean;
  summary: {
    queue_count: number;
    reminder_count: number;
    older_than_days: number;
    reminder_days: number;
  };
  items: HomeworkReviewQueueItem[];
  pagination?: PaginationMeta;
}
export interface StudentHomeworkProgressItem {
  homework_module_id: number;
  homework_module_name: string;
  homework_created_at: string | null;
  assessment: {
    id: number | null;
    title: string | null;
  };
  attempts_total: number;
  completed_attempts: number;
  latest_completed_at: string | null;
  latest_score_percent: number | null;
  weak_area_outcomes: HomeworkWeakAreaOutcome[];
}
export interface HomeworkWeakArea {
  criterion_name: string;
  avg_percent: number;
  attempts: number;
}
export interface CustomHomeworkGenerationResponse {
  success: boolean;
  message: string;
  homework_module: { id: number; name: string };
  source_module: { id: number; name: string };
  student: { id: number; name: string; email: string };
  analysis: {
    submissions_analyzed: number;
    weak_areas: HomeworkWeakArea[];
    feedback_themes: string[];
  };
  generated: {
    content: { id: number; code: string; title: string; link: string };
    assessment: {
      id: number;
      code: string;
      title: string;
      rubric_id: number;
      generation_mode?: 'ai' | 'fallback';
      generation_warning?: string | null;
      link: string;
    };
  };
}
export interface CustomHomeworkTelemetrySummary {
  total_events: number;
  success_events: number;
  error_events: number;
  fallback_events: number;
  average_duration_ms: number;
  total_estimated_cost_usd: number;
}
export interface CustomHomeworkTelemetryTrendItem {
  date: string;
  total_events: number;
  success_events: number;
  error_events: number;
  fallback_events: number;
}
export interface CustomHomeworkTelemetryEvent {
  id: number;
  status: string;
  duration_ms: number;
  content_generation_ms: number | null;
  assessment_generation_ms: number | null;
  assessment_generation_mode: string | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
  estimated_cost_usd: number | null;
  error_message: string | null;
  metadata: {
    source_module_id?: number | null;
    student_user_id?: number | null;
    level?: string | null;
    num_sections?: number | null;
    question_count?: number | null;
    include_diagrams?: boolean | null;
    include_images?: boolean | null;
    assessment_provider?: string | null;
    assessment_model?: string | null;
    assessment_generation_mode?: string | null;
    assessment_generation_warning?: string | null;
    submission_rows?: number | null;
    completed_rows?: number | null;
    weak_area_count?: number | null;
    generated_question_count?: number | null;
    homework_module_id?: number | null;
  };
  created_at: string;
  owner: { id: number; name: string; email: string | null };
}
export interface HomeworkWorkflowAuditEvent {
  id: number;
  action: string;
  status: string | null;
  target_count: number;
  updated_count: number;
  skipped_count: number;
  module_ids: number[];
  metadata: Record<string, any>;
  created_at: string;
  owner: { id: number; name: string; email: string | null };
}
export interface CustomHomeworkTelemetryResponse {
  success: boolean;
  summary: CustomHomeworkTelemetrySummary;
  daily_trend: CustomHomeworkTelemetryTrendItem[];
  recent_events: CustomHomeworkTelemetryEvent[];
  workflow_recent_events: HomeworkWorkflowAuditEvent[];
  workflow_metrics?: {
    review_backlog_count: number;
    average_publish_latency_hours: number;
    published_completion_rate_percent: number;
    published_modules: number;
  };
}
export interface GenerationTelemetrySummary {
  total_events: number;
  success_events: number;
  error_events: number;
  error_rate_percent: number;
  average_duration_ms: number;
  total_estimated_cost_usd: number;
}
export interface GenerationTelemetryTypeItem {
  generation_type: string;
  total_events: number;
  success_events: number;
  error_events: number;
  error_rate_percent: number;
  average_duration_ms: number;
  total_estimated_cost_usd: number;
}
export interface GenerationTelemetryTrendItem {
  date: string;
  total_events: number;
  success_events: number;
  error_events: number;
  total_estimated_cost_usd: number;
}
export interface GenerationTelemetryEvent {
  id: number;
  generation_type: string;
  status: string;
  provider: string | null;
  model: string | null;
  duration_ms: number;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
  estimated_cost_usd: number | null;
  error_type: string | null;
  error_message: string | null;
  metadata: Record<string, any>;
  created_at: string;
  owner: { id: number; name: string; email: string | null };
}
export interface GenerationTelemetryResponse {
  success: boolean;
  summary: GenerationTelemetrySummary;
  by_type: GenerationTelemetryTypeItem[];
  daily_trend: GenerationTelemetryTrendItem[];
  recent_events: GenerationTelemetryEvent[];
}
export interface BudgetGuardrailSummary {
  users_analyzed: number;
  users_at_or_above_budget: number;
  users_near_budget: number;
  total_spent_last_24h_usd: number;
  average_spent_last_24h_usd: number;
}
export interface BudgetGuardrailItem {
  user: { id: number; name: string; email: string | null };
  spent_last_24h_usd: number;
  daily_budget_usd: number;
  remaining_usd: number;
  usage_percent: number;
  at_or_above_budget: boolean;
  near_budget: boolean;
}
export interface BudgetGuardrailsResponse {
  success: boolean;
  config: {
    enabled: boolean;
    daily_budget_usd: number;
    warning_threshold_percent: number;
  };
  summary: BudgetGuardrailSummary;
  items: BudgetGuardrailItem[];
}
export interface GenerationJobTimelineEvent {
  status: string;
  at: string;
}
export interface GenerationJobItem {
  id: number;
  user_id: number;
  job_type: string;
  status: string;
  source_route: string | null;
  retry_count: number;
  max_retries: number;
  scheduled_for: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string | null;
  updated_at: string | null;
  error_message: string | null;
  payload: Record<string, any> | null;
  result: Record<string, any> | null;
  timeline: GenerationJobTimelineEvent[];
}
export interface GenerationJobsResponse {
  success: boolean;
  items: GenerationJobItem[];
}
export interface GenerationJobDeadLetterItem {
  id: number;
  job_id: number;
  user_id: number;
  owner_name: string;
  owner_email: string | null;
  job_type: string;
  status: string;
  retry_count: number;
  max_retries: number;
  error_message: string | null;
  payload: Record<string, any> | null;
  result: Record<string, any> | null;
  dead_letter_reason: string | null;
  created_at: string | null;
}
export interface GenerationJobDeadLettersResponse {
  success: boolean;
  items: GenerationJobDeadLetterItem[];
}
export interface PromptRegistryItem {
  id: number;
  user_id: number | null;
  generation_type: string;
  prompt_key: string;
  version: number;
  prompt_text: string;
  provider: string | null;
  model: string | null;
  temperature: number | null;
  max_tokens: number | null;
  notes: string | null;
  is_active: boolean;
  created_at: string | null;
}
export interface PromptRegistryResponse {
  success: boolean;
  items: PromptRegistryItem[];
}
export interface ContentPlannerJob {
  id: number;
  topics: string;
  level?: string | null;
  num_sections: number;
  template_id?: string | null;
  include_diagrams?: boolean | null;
  include_images?: boolean | null;
  include_mascot?: boolean | null;
  include_beautify_text?: boolean | null;
  rubric_id?: number | null;
  scheduled_for: string;
  status: 'scheduled' | 'processing' | 'completed' | 'failed' | 'cancelled';
  error_message?: string | null;
  published_content_id?: number | null;
  published_code?: string | null;
  created_at: string;
  updated_at: string;
}
export const contentAPI = {
  generate: (data: {
    topics: string;
    level?: string;
    num_sections?: number;
    rubric_id?: number;
    rubric_context?: string;
    template_id?: string;
    include_diagrams?: boolean;
    include_images?: boolean;
    include_mascot?: boolean;
    include_beautify_text?: boolean;
  }) => api.post<{ success: boolean; content: GeneratedContent; generation_trace?: GenerationTrace | null; generation_job_id?: number | null }>('/content/generate', data),
  publish: (data: { content: GeneratedContent; rubric_id?: number; include_video?: boolean; module_id?: number; module_name?: string; course_id?: number | null }) =>
    api.post('/content/publish', data),
  getMy: () => api.get<{ success: boolean; items: PublishedContentItem[] }>('/content/my'),
  getMyItem: (id: number) => api.get<{ success: boolean; item: PublishedContentItem }>(`/content/my/${id}`),
  updateMy: (id: number, data: { content: GeneratedContent; rubric_id?: number | null }) =>
    api.put<{ success: boolean; item: PublishedContentItem }>(`/content/my/${id}`, data),
  deleteMy: (id: number) => api.delete(`/content/my/${id}`),
  setCourse: (id: number, courseId: number | null) => api.put<{ success: boolean }>(`/content/my/${id}/course`, { course_id: courseId }),
  getByCode: (code: string) => api.get(`/content/take/${code}`),
  regenerateVisual: (data: {
    visual: ContentVisual;
    content_title?: string;
    section_heading?: string;
    section_body?: string;
  }) => api.post<{ success: boolean; visual: ContentVisual }>('/content/regenerate-visual', data),
  regenerateMascot: (data: {
    mascot: ContentMascot;
    content_title?: string;
    section_heading?: string;
    section_body?: string;
  }) => api.post<{ success: boolean; mascot: ContentMascot }>('/content/regenerate-mascot', data),
  submitQuiz: (data: { code: string; student_name: string; answers: { question_number: number; value: string }[] }) =>
    api.post('/content/submit-quiz', data),
  getSectionAudio: (code: string, sectionIndex: number, voiceId = 'eve', language = 'en') =>
    api.get(`/content/audio/${code}/${sectionIndex}`, {
      params: { voice_id: voiceId, language },
      responseType: 'blob'
    }),
  getCheckpointQuestionAudio: (code: string, questionIndex: number, voiceId = 'eve', language = 'en') =>
    api.get(`/content/checkpoint-audio/${code}/${questionIndex}`, {
      params: { voice_id: voiceId, language },
      responseType: 'blob'
    }),
  getVideoStatus: (code: string) => api.get(`/content/video-status/${code}`),
  getVideoContent: (code: string) => api.get(`/content/video/${code}/content`, { responseType: 'blob' }),
  getVideoContentUrl: (code: string) => `${API_BASE_URL}/content/video/${encodeURIComponent(code)}/content`,
  exportPptx: (content: GeneratedContent, provider?: 'anthropic' | 'openai') =>
    api.post('/content/export/pptx', { content, provider }, { responseType: 'blob' }),
  exportLectureNotes: (content: GeneratedContent) =>
    api.post('/content/export/lecture-notes', { content }, { responseType: 'blob' }),
  exportScorm: (content: GeneratedContent) =>
    api.post('/content/export/scorm', { content }, { responseType: 'blob' }),
  getTemplates: () => api.get<{ success: boolean; templates: ContentTemplate[] }>('/content/templates'),
  uploadTemplate: (file: File) => {
    const form = new FormData();
    form.append('template', file);
    return api.post('/content/template', form, { headers: { 'Content-Type': 'multipart/form-data' } });
  },
  deleteTemplate: (templateId: string) => api.delete(`/content/template/${encodeURIComponent(templateId)}`),
  uploadTopicsFile: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return api.post<{
      success: boolean;
      topics: string;
      file_name?: string;
      suggested_sections?: number;
      detected_outline_items?: number;
      inference_note?: string;
      confidence?: 'high' | 'medium' | 'low';
      inference_method?: 'ai' | 'heuristic';
    }>('/content/topics/upload', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },
  schedulePlanner: (data: {
    topics: string;
    level?: string;
    num_sections?: number;
    rubric_id?: number;
    rubric_context?: string;
    template_id?: string;
    scheduled_for: string;
    include_diagrams?: boolean;
    include_images?: boolean;
    include_mascot?: boolean;
    include_beautify_text?: boolean;
  }) => api.post('/content/planner/schedule', data),
  getPlannerJobs: () => api.get<{ success: boolean; jobs: ContentPlannerJob[] }>('/content/planner/jobs'),
  cancelPlannerJob: (id: number) => api.post(`/content/planner/${id}/cancel`),
  saveHistory: (data: { content: GeneratedContent; input?: any }) =>
    api.post<{ success: boolean; item: ContentHistoryItem }>('/content/history', data),
  updateHistoryItem: (id: number, data: { content: GeneratedContent; input?: any }) =>
    api.put<{ success: boolean; item: ContentHistoryItem }>(`/content/history/${id}`, data),
  getHistory: () => api.get<{ success: boolean; items: ContentHistoryItem[] }>('/content/history'),
  getHistoryItem: (id: number) => api.get<{ success: boolean; item: ContentHistoryItem }>(`/content/history/${id}`),
  deleteHistoryItem: (id: number) => api.delete(`/content/history/${id}`),
  clearHistory: () => api.delete('/content/history'),
  saveProgress: (data: {
    code: string;
    student_name: string;
    current_section?: number;
    checkpoint_answers?: Record<number, string>;
    progress?: any;
    completed?: boolean;
    score?: number | null;
  }) => api.post('/content/progress', data),
  getProgress: (code: string, studentName: string) =>
    api.get(`/content/progress/${code}`, { params: { student_name: studentName } }),
  streamJobProgress: (
    jobId: number,
    callbacks: {
      onProgress?: (data: { status: string; progress: any }) => void;
      onDone?: (status: string) => void;
      onError?: (message: string) => void;
    }
  ): (() => void) => {
    const token = localStorage.getItem('token');
    const url = `${API_BASE_URL}/content/jobs/${jobId}/progress-stream${token ? `?token=${encodeURIComponent(token)}` : ''}`;
    const es = new EventSource(url);

    es.addEventListener('connected', () => {});
    es.addEventListener('progress', (e: MessageEvent) => {
      try {
        const data = JSON.parse(e.data);
        callbacks.onProgress?.(data);
      } catch (_) {}
    });
    es.addEventListener('done', (e: MessageEvent) => {
      try {
        const data = JSON.parse(e.data);
        callbacks.onDone?.(data.status);
      } catch (_) {}
      es.close();
    });
    es.addEventListener('error', (e: MessageEvent) => {
      try {
        const data = JSON.parse((e as any).data || '{}');
        callbacks.onError?.(data.message || 'Stream error');
      } catch (_) {
        callbacks.onError?.('Stream error');
      }
      es.close();
    });
    es.onerror = () => {
      callbacks.onError?.('Connection lost');
      es.close();
    };

    return () => es.close();
  },
};

// ─── Batched PPTX job API ────────────────────────────────────────────────────


export interface PptxJobProgress {
  step?: 'extracting' | 'populating' | 'building' | 'merging' | 'done' | 'failed';
  chunk?: number;
  totalChunks?: number;
  turn?: number;
  totalTurns?: number;
  finalReady?: boolean;
}

export interface PptxJobStatus {
  id: number;
  status: 'processing' | 'completed' | 'failed' | 'scheduled' | 'queued' | 'retrying' | 'cancelled';
  progress: PptxJobProgress;
  error_message?: string | null;
  created_at: string;
  updated_at: string;
}

export const pptxJobsAPI = {
  create: (content: GeneratedContent, useAI = true) =>
    api.post<{ success: boolean; jobId: number }>('/pptx-jobs', { content, useAI }),
  getStatus: (jobId: number) =>
    api.get<PptxJobStatus & { success: boolean }>(`/pptx-jobs/${jobId}`),
  retry: (jobId: number) =>
    api.post<{ success: boolean }>(`/pptx-jobs/${jobId}/retry`),
  download: (jobId: number) =>
    api.get(`/pptx-jobs/${jobId}/download`, { responseType: 'blob' }),
  downloadPartial: (jobId: number) =>
    api.get(`/pptx-jobs/${jobId}/download-partial`, { responseType: 'blob' }),
};

export interface VideoGenJob {
  id: number;
  prompt: string;
  model: string;
  duration_seconds: number;
  aspect_ratio: string;
  resolution: string;
  generate_audio: boolean;
  status: 'processing' | 'completed' | 'failed';
  video_url: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export const videoGenAPI = {
  create: (data: {
    prompt: string;
    duration?: number;
    aspect_ratio?: string;
    resolution?: string;
    generate_audio?: boolean;
  }) => api.post<{ success: boolean; job: VideoGenJob }>('/video-gen', data),
  list: (limit = 30) =>
    api.get<{ success: boolean; jobs: VideoGenJob[] }>('/video-gen/jobs', { params: { limit } }),
  getStatus: (jobId: number) =>
    api.get<{ success: boolean; job: VideoGenJob }>(`/video-gen/jobs/${jobId}`),
  remove: (jobId: number) => api.delete<{ success: boolean }>(`/video-gen/jobs/${jobId}`),
  // <video> tags can't send an Authorization header, so fetch the file as a
  // blob (the request interceptor attaches the auth token) and hand back an
  // object URL for the caller to use as the <video src>.
  getVideoBlob: (jobId: number) => api.get(`/video-gen/jobs/${jobId}/video`, { responseType: 'blob' }),
};

export interface Course {
  id: number;
  organisation_id: number | null;
  name: string;
  code: string | null;
  description: string | null;
  term: string | null;
  start_date: string | null;
  end_date: string | null;
  owner_user_id: number;
  status: string;
  created_at: string;
}

export interface CourseStaffMember {
  user_id: number;
  role: string;
  name: string;
  email: string;
}

export interface CourseEnrollment {
  id: number;
  student_user_id: number;
  status: string;
  enrolled_at: string;
  name: string;
  email: string;
  cohort_id?: number | null;
  cohort_name?: string | null;
}

export interface GradeCategory {
  id: number;
  name: string;
  weight_percent: number;
}

export interface GradeItem {
  id: number;
  grade_category_id: number | null;
  item_type: string;
  item_id: number;
  title: string | null;
  max_points: number | null;
}

export interface GradebookRow {
  student_user_id: number;
  name: string;
  email: string;
  item_scores: Record<number, number | null>;
  category_averages: Record<number, number | null>;
  final_grade_percent: number | null;
}

export interface CourseBuildProgress {
  phase: string;
  course: { status: string; id: number | null };
  category: { status: string };
  modules: { name: string; status: string; module_id: number | null; lesson: string; quiz: string; error: string | null }[];
  students: { status: string; enrolled: number; invited: number; emailed: number; failed: number; failed_emails?: string[]; error?: string };
}
export interface CourseBuildJob {
  id: number;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'interrupted';
  course_id: number | null;
  course_name: string | null;
  error_message: string | null;
  progress: CourseBuildProgress | null;
}
export interface CourseBuildConfig {
  existing_course_id?: number | null;
  course: { name: string; code?: string; term?: string; description?: string };
  modules: { name: string; lesson_topics: string; quiz_topics: string; lesson: boolean; quiz: boolean }[];
  options: { level: string; lesson_sections: number; lesson_images: boolean; quiz_questions: number; summary_videos: boolean };
  students: string[];
  cohort_id?: number;
}

export const courseBuilderAPI = {
  outline: (data: { name: string; description?: string; module_count?: number; level?: string }) =>
    api.post<{ success: boolean; description: string; modules: { name: string; lesson_topics: string; quiz_topics: string }[] }>('/course-builder/outline', data, { timeout: 120000 }),
  start: (config: CourseBuildConfig) => api.post<{ success: boolean; job_id: number }>('/course-builder/jobs', config),
  list: () => api.get<{ success: boolean; jobs: CourseBuildJob[] }>('/course-builder/jobs'),
  get: (id: number) => api.get<{ success: boolean; job: CourseBuildJob }>(`/course-builder/jobs/${id}`),
  resume: (id: number) => api.post<{ success: boolean }>(`/course-builder/jobs/${id}/resume`),
};

export interface Cohort {
  id: number;
  organisation_id: number | null;
  name: string;
  code: string | null;
  intake_date: string | null;
  end_date: string | null;
  status: string;
  owner_user_id: number;
  created_at: string;
  member_count?: number;
}
export interface CohortMember { id: number; name: string; email: string; added_at: string }
export interface CohortEnrolResult { email: string; success: boolean; student_user_id?: number; name?: string; invited?: boolean; email_sent?: boolean; error?: string }

export const cohortsAPI = {
  create: (data: { name: string; code?: string; intake_date?: string; end_date?: string }) =>
    api.post<{ success: boolean; cohort: Cohort }>('/cohorts', data),
  list: () => api.get<{ success: boolean; cohorts: Cohort[] }>('/cohorts'),
  get: (id: number) => api.get<{ success: boolean; cohort: Cohort; members: CohortMember[]; courses: { id: number; name: string; code: string | null }[] }>(`/cohorts/${id}`),
  update: (id: number, data: Partial<Pick<Cohort, 'name' | 'code' | 'intake_date' | 'end_date' | 'status'>>) =>
    api.put<{ success: boolean; cohort: Cohort }>(`/cohorts/${id}`, data),
  delete: (id: number) => api.delete<{ success: boolean }>(`/cohorts/${id}`),
  addMembers: (id: number, emails: string[]) =>
    api.post<{ success: boolean; results: CohortEnrolResult[] }>(`/cohorts/${id}/members`, { emails }),
  removeMember: (id: number, studentUserId: number) =>
    api.delete<{ success: boolean }>(`/cohorts/${id}/members/${studentUserId}`),
  enrolCourse: (id: number, courseId: number) =>
    api.post<{ success: boolean; results: CohortEnrolResult[] }>(`/cohorts/${id}/enrol-course`, { course_id: courseId }),
};

export const coursesAPI = {
  // organisation_id: super admin only (others' courses always go to their own organisation).
  create: (data: { name: string; code?: string; description?: string; term?: string; start_date?: string; end_date?: string; organisation_id?: number | null }) =>
    api.post<{ success: boolean; course: Course }>('/courses', data),
  organisations: () => api.get<{ success: boolean; organisations: { id: number; name: string }[] }>('/courses/organisations'),
  setOrganisation: (courseId: number, organisationId: number | null) =>
    api.put<{ success: boolean; course: Course }>(`/courses/${courseId}/organisation`, { organisation_id: organisationId }),
  list: () => api.get<{ success: boolean; courses: Course[] }>('/courses'),
  get: (courseId: number) =>
    api.get<{ success: boolean; course: Course; staff: CourseStaffMember[]; enrollment_count: number; modules: { id: number; name: string; item_count: number }[] }>(`/courses/${courseId}`),
  update: (courseId: number, data: Partial<Course>) => api.put<{ success: boolean; course: Course }>(`/courses/${courseId}`, data),
  remove: (courseId: number) => api.delete<{ success: boolean }>(`/courses/${courseId}`),

  addStaff: (courseId: number, email: string, role = 'lecturer') =>
    api.post<{ success: boolean; staff: CourseStaffMember }>(`/courses/${courseId}/staff`, { email, role }),
  removeStaff: (courseId: number, userId: number) => api.delete<{ success: boolean }>(`/courses/${courseId}/staff/${userId}`),

  listEnrollments: (courseId: number) =>
    api.get<{ success: boolean; enrollments: CourseEnrollment[] }>(`/courses/${courseId}/enrollments`),
  enroll: (courseId: number, emails: string[]) =>
    api.post<{ success: boolean; results: Array<{ email: string; success: boolean; error?: string; name?: string }> }>(
      `/courses/${courseId}/enrollments`,
      { emails }
    ),
  unenroll: (courseId: number, studentUserId: number) =>
    api.delete<{ success: boolean }>(`/courses/${courseId}/enrollments/${studentUserId}`),

  listGradeCategories: (courseId: number) =>
    api.get<{ success: boolean; categories: GradeCategory[] }>(`/courses/${courseId}/grade-categories`),
  createGradeCategory: (courseId: number, data: { name: string; weight_percent: number }) =>
    api.post<{ success: boolean; category: GradeCategory }>(`/courses/${courseId}/grade-categories`, data),
  removeGradeCategory: (courseId: number, categoryId: number) =>
    api.delete<{ success: boolean }>(`/courses/${courseId}/grade-categories/${categoryId}`),

  listGradeItems: (courseId: number) =>
    api.get<{ success: boolean; items: GradeItem[] }>(`/courses/${courseId}/grade-items`),
  createGradeItem: (courseId: number, data: { grade_category_id?: number | null; item_type: string; item_id: number; title?: string; max_points?: number }) =>
    api.post<{ success: boolean; item: GradeItem }>(`/courses/${courseId}/grade-items`, data),
  updateGradeItem: (courseId: number, itemId: number, data: { grade_category_id?: number | null; title?: string; max_points?: number | null }) =>
    api.put<{ success: boolean }>(`/courses/${courseId}/grade-items/${itemId}`, data),
  removeGradeItem: (courseId: number, itemId: number) =>
    api.delete<{ success: boolean }>(`/courses/${courseId}/grade-items/${itemId}`),

  getGradebook: (courseId: number) =>
    api.get<{ success: boolean; categories: GradeCategory[]; items: GradeItem[]; grades: GradebookRow[] }>(`/courses/${courseId}/gradebook`),
};

export const modulesAPI = {
  list: () => api.get<{ success: boolean; modules: LearningModule[] }>('/modules'),
  listAvailableStudents: () => api.get<{ success: boolean; students: { id: number; name: string; email: string }[] }>('/modules/students/available'),
  create: (name: string, courseId?: number | null) => api.post<{ success: boolean; module: LearningModule }>('/modules', { name, course_id: courseId ?? null }),
  update: (id: number, name: string) => api.put(`/modules/${id}`, { name }),
  setCourse: (id: number, courseId: number | null) => api.put(`/modules/${id}`, { course_id: courseId }),
  remove: (id: number) => api.delete(`/modules/${id}`),
  addItem: (moduleId: number, itemType: 'content' | 'assessment', itemId: number, sectionIndex?: number) =>
    api.post(`/modules/${moduleId}/items`, { item_type: itemType, item_id: itemId, section_index: sectionIndex }),
  removeItem: (moduleId: number, moduleItemId: number) => api.delete(`/modules/${moduleId}/items/${moduleItemId}`),
  reorderItems: (moduleId: number, itemIds: number[]) => api.put(`/modules/${moduleId}/reorder`, { item_ids: itemIds }),
  addStudent: (moduleId: number, studentUserId: number) => api.post(`/modules/${moduleId}/students`, { student_user_id: studentUserId }),
  removeStudent: (moduleId: number, studentUserId: number) => api.delete(`/modules/${moduleId}/students/${studentUserId}`),
  getHomeworkHistory: (params?: { limit?: number; offset?: number; bypass_cache?: boolean }) =>
    api.get<{ success: boolean; items: HomeworkHistoryItem[]; pagination?: PaginationMeta }>('/modules/homework-history', { params }),
  getHomeworkReviewQueue: (params?: { status?: 'all' | 'draft' | 'reviewed'; older_than_days?: number; reminder_days?: number; limit?: number; offset?: number; bypass_cache?: boolean }) =>
    api.get<HomeworkReviewQueueResponse>('/modules/homework-review-queue', { params }),
  getHomeworkOutcomes: (params?: { limit?: number; offset?: number; bypass_cache?: boolean }) =>
    api.get<{ success: boolean; items: HomeworkOutcomeItem[]; pagination?: PaginationMeta }>('/modules/homework-outcomes', { params }),
  getHomeworkTrends: (params?: { student_id?: number; limit?: number; offset?: number; bypass_cache?: boolean }) =>
    api.get<HomeworkTrendsResponse>('/modules/homework-trends', { params }),
  updateHomeworkWorkflow: (
    moduleId: number,
    data: { status: 'draft' | 'reviewed' | 'published'; review_notes?: string | null }
  ) => api.put<{ success: boolean; workflow: any }>(`/modules/${moduleId}/homework-workflow`, data),
  bulkUpdateHomeworkWorkflow: (
    moduleIds: number[],
    data: { status: 'draft' | 'reviewed' | 'published' }
  ) => api.put<{
    success: boolean;
    updated_count: number;
    skipped_ids: number[];
    skipped_details?: Array<{ module_id: number; blockers: string[] }>;
  }>('/modules/homework-workflow/bulk', {
    module_ids: moduleIds,
    status: data.status,
  }),
  generateCustomHomework: (
    moduleId: number,
    data: {
      student_user_id: number;
      student_name?: string;
      level?: string;
      num_sections?: number;
      question_count?: number;
      include_diagrams?: boolean;
      include_images?: boolean;
    }
  ) => api.post<CustomHomeworkGenerationResponse>(`/modules/${moduleId}/custom-homework`, data),
  getCustomHomeworkTelemetry: () =>
    api.get<CustomHomeworkTelemetryResponse>('/modules/admin/custom-homework-telemetry'),
  getGenerationTelemetry: (params?: { days?: number; limit?: number }) =>
    api.get<GenerationTelemetryResponse>('/modules/admin/generation-telemetry', { params }),
  getBudgetGuardrails: (params?: { limit?: number; near_threshold_percent?: number }) =>
    api.get<BudgetGuardrailsResponse>('/modules/admin/budget-guardrails', { params }),
  getGenerationJobs: (params?: { limit?: number; scope?: 'mine' | 'all'; include_full_result?: boolean }) =>
    api.get<GenerationJobsResponse>('/modules/generation-jobs', { params }),
  getGenerationJobDeadLetters: (params?: { limit?: number }) =>
    api.get<GenerationJobDeadLettersResponse>('/modules/generation-jobs/dead-letters', { params }),
  retryGenerationJob: (id: number) =>
    api.post<{ success: boolean; message: string }>(`/modules/generation-jobs/${id}/retry`),
  getPromptRegistry: (params?: { generation_type?: string; scope?: 'mine' | 'all'; limit?: number }) =>
    api.get<PromptRegistryResponse>('/modules/admin/prompt-registry', { params }),
  createPromptRegistryVersion: (data: {
    generation_type: string;
    prompt_key?: string;
    prompt_text: string;
    provider?: string | null;
    model?: string | null;
    temperature?: number | null;
    max_tokens?: number | null;
    notes?: string | null;
    is_active?: boolean;
    is_global?: boolean;
  }) => api.post<{ success: boolean; item: PromptRegistryItem }>('/modules/admin/prompt-registry', data),
  getStudentModules: () => api.get<{ success: boolean; modules: LearningModule[] }>('/modules/student'),
  getStudentHomeworkProgress: () =>
    api.get<{ success: boolean; items: StudentHomeworkProgressItem[] }>('/modules/student/homework-progress'),
};

// ── Slide Template Populator (Labs) ──────────────────────────
export type SlideType =
  | 'title'
  | 'learning_objectives'
  | 'content'
  | 'question'
  | 'activity'
  | 'summary'
  | 'quiz'
  | 'transition'
  | 'unknown';

export interface GeneratedSlide {
  slideIndex: number;
  slideType: SlideType;
  title: string;
  bullets: string[];
  backgroundId?: string;
}

export interface TemplateBackground {
  id: string;
  label: string;
  isDark: boolean;
  previewCss: string;
  imageFilename: string | null;
  bgXml: string;
  sourceZipEntry?: string | null;
}

export interface TemplateImageAsset {
  id: string;
  label: string;
  filename: string;
  sourceZipEntry: string;
  mimeType: string;
  sizeBytes: number;
  usedAsBackground: boolean;
  vision?: {
    shortLabel?: string;
    description?: string;
    likelyBackground?: boolean;
  } | null;
}

export type DetailLevel = 'minimal' | 'standard' | 'detailed' | 'comprehensive';

export interface SlideBatchUnit {
  title: string;
  slideCount: number;
  includeQuiz: boolean;
}

export type SlideBatchJobStatus = 'scheduled' | 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled';

export interface SlideBatchListItem {
  id: number;
  status: SlideBatchJobStatus;
  createdAt: string;
  scheduledFor: string | null;
  errorMessage: string | null;
  unitCount: number;
  units: { title: string; slideCount: number; includeQuiz: boolean }[];
  subject: string;
  level: string;
  detailLevel: string;
}

export interface SlideBatchStatus {
  id: number;
  status: SlideBatchJobStatus;
  scheduledFor: string | null;
  unitCount: number;
  errorMessage: string | null;
  progress: {
    completedUnits?: number;
    totalUnits?: number;
    contentReady?: boolean;
  };
}

export const slideGenAPI = {
  analyse: (file: File): Promise<{ sessionId: string; backgrounds: TemplateBackground[]; images?: TemplateImageAsset[] }> => {
    const form = new FormData();
    form.append('template', file);
    return api.post('/slide-gen/analyse', form, { headers: { 'Content-Type': 'multipart/form-data' } })
      .then((r) => r.data);
  },
  generateContent: (params: {
    topic: string;
    teachingGoal?: string;
    subject?: string;
    level?: string;
    slideCount?: number;
    detailLevel?: DetailLevel;
    backgrounds?: TemplateBackground[];
  }): Promise<{ content: GeneratedSlide[] }> => {
    return api.post('/slide-gen/generate-content', params).then((r) => r.data);
  },
  populate: (params: {
    sessionId: string;
    topic: string;
    subject?: string;
    level?: string;
    content: GeneratedSlide[];
    backgrounds: Record<number, string>;
    templateBgs: TemplateBackground[];
    templateImages?: TemplateImageAsset[];
    generateImages?: boolean;
  }): Promise<Blob> => {
    return api.post('/slide-gen/populate', params, { responseType: 'blob' })
      .then((r) => r.data as Blob);
  },
  createBatch: (params: {
    units: SlideBatchUnit[];
    subject?: string;
    level?: string;
    detailLevel?: DetailLevel;
    scheduledFor?: string | null;
    sessionId?: string;
    backgrounds?: TemplateBackground[];
    templateBgs?: TemplateBackground[];
    templateImages?: TemplateImageAsset[];
    generateImages?: boolean;
  }): Promise<{ success: boolean; jobId: number }> => {
    return api.post('/slide-gen/batch', params).then((r) => r.data);
  },
  listBatches: (limit?: number): Promise<{ success: boolean; jobs: SlideBatchListItem[] }> => {
    return api.get('/slide-gen/batch', { params: limit ? { limit } : {} }).then((r) => r.data);
  },
  getBatchStatus: (jobId: number): Promise<{ success: boolean } & SlideBatchStatus> => {
    return api.get(`/slide-gen/batch/${jobId}`).then((r) => r.data);
  },
  downloadBatch: (jobId: number): Promise<Blob> => {
    return api.get(`/slide-gen/batch/${jobId}/download`, { responseType: 'blob' })
      .then((r) => r.data as Blob);
  },
};

// ── Moodle integration API ─────────────────────────────────────
export interface MoodleConnection {
  moodle_url: string;
  site_name: string | null;
  moodle_user_id: number | null;
}

export interface MoodleCourse {
  id: number;
  fullname: string;
  shortname: string;
  summary: string;
}

export interface MoodleAssignment {
  id: number;
  cmid: number;
  name: string;
  duedate: number;
  nosubmissions: number;
}

export interface MoodleQuiz {
  id: number;
  coursemodule: number;
  name: string;
  intro: string;
  timelimit: number;
  sumgrades: number;
}

export interface MoodleUser {
  id: number;
  fullname: string;
  email: string;
  username: string;
}

export interface GradeEntry {
  moodle_user_id: number;
  grade: number;
  feedback?: string;
}

export const moodleAPI = {
  getSettings: () => api.get<{ success: boolean; connection: MoodleConnection | null }>('/moodle/settings'),
  saveSettings: (data: { moodle_url: string; moodle_token: string }) =>
    api.post<{ success: boolean; site_name: string; moodle_url: string; moodle_user_id: number | null }>('/moodle/settings', data),
  deleteSettings: () => api.delete('/moodle/settings'),
  getCourses: () => api.get<{ success: boolean; courses: MoodleCourse[] }>('/moodle/courses'),
  getAssignments: (courseId: number) =>
    api.get<{ success: boolean; assignments: MoodleAssignment[] }>(`/moodle/courses/${courseId}/assignments`),
  getQuizzes: (courseId: number) =>
    api.get<{ success: boolean; quizzes: MoodleQuiz[] }>(`/moodle/courses/${courseId}/quizzes`),
  getCourseUsers: (courseId: number) =>
    api.get<{ success: boolean; users: MoodleUser[] }>(`/moodle/courses/${courseId}/users`),
  pushGrades: (data: { assignment_cmid: number; grades: GradeEntry[] }) =>
    api.post<{ success: boolean; pushed: number }>('/moodle/grades/push', data),
  importXml: (xml: string) =>
    api.post<{ success: boolean; question_count: number; title: string; history_id: number }>('/moodle/import/xml', { xml }),
};

// Authentication API
export const authAPI = {
  register: async (
    email: string,
    password: string,
    name?: string,
    accountType?: 'individual' | 'organisation',
    organisationName?: string
  ) => {
    const response = await api.post('/auth/register', {
      email,
      password,
      name,
      account_type: accountType,
      organisation_name: organisationName
    });
    return {
      user: response.data.user,
      token: response.data.token || null,
      requiresVerification: response.data.requiresVerification || false,
      message: response.data.message,
      verificationUrl: response.data.verificationUrl
    };
  },
  
  login: async (email: string, password: string) => {
    const response = await api.post('/auth/login', { email, password });
    return {
      user: response.data.user,
      token: response.data.token
    };
  },
  
  logout: async () => {
    try {
      await api.post('/auth/logout');
    } catch (error) {
      // Ignore errors on logout
    }
  },
  
  getCurrentUser: async (token: string) => {
    const response = await api.get('/auth/me', {
      headers: { Authorization: `Bearer ${token}` }
    });
    return response.data.user;
  },
  
  updateProfile: async (token: string, name?: string, email?: string) => {
    const response = await api.put('/auth/profile', { name, email }, {
      headers: { Authorization: `Bearer ${token}` }
    });
    return response.data.user;
  },
  
  changePassword: async (token: string, currentPassword: string, newPassword: string) => {
    await api.put('/auth/change-password', { currentPassword, newPassword }, {
      headers: { Authorization: `Bearer ${token}` }
    });
  },
  
  verifyEmail: async (token: string) => {
    const response = await api.get(`/auth/verify-email?token=${token}`);
    return response.data;
  },
  
  resendVerification: async (email: string) => {
    const response = await api.post('/auth/resend-verification', { email });
    return response.data;
  },

  getSetupInfo: async (token: string) => {
    const response = await api.get('/auth/setup-account', { params: { token } });
    return response.data as { valid: boolean; email: string; name: string; purpose: 'invite' | 'reset' };
  },

  setupAccount: async (token: string, password: string, name?: string) => {
    const response = await api.post('/auth/setup-account', { token, password, name });
    return response.data as { success: boolean; email: string; purpose: 'invite' | 'reset' };
  },

  forgotPassword: async (email: string) => {
    const response = await api.post('/auth/forgot-password', { email });
    return response.data as { success: boolean; message: string };
  },
  
  // Admin endpoints
  getPendingUsers: async (token: string) => {
    const response = await api.get('/auth/admin/pending-users', {
      headers: { Authorization: `Bearer ${token}` }
    });
    return Array.isArray(response.data?.users) ? response.data.users : [];
  },
  
  getAllUsers: async (token: string) => {
    const response = await api.get('/auth/admin/users', {
      headers: { Authorization: `Bearer ${token}` }
    });
    return Array.isArray(response.data?.users) ? response.data.users : [];
  },

  getOrganisations: async (token: string) => {
    const response = await api.get('/auth/admin/organisations', {
      headers: { Authorization: `Bearer ${token}` }
    });
    return Array.isArray(response.data?.organisations) ? response.data.organisations : [];
  },

  getDepartments: async (token: string) => {
    const response = await api.get('/auth/admin/departments', {
      headers: { Authorization: `Bearer ${token}` }
    });
    return Array.isArray(response.data?.departments) ? response.data.departments : [];
  },

  createOrganisation: async (token: string, name: string) => {
    const response = await api.post('/auth/admin/organisations', { name }, {
      headers: { Authorization: `Bearer ${token}` }
    });
    return response.data;
  },

  updateOrganisationFeatures: async (token: string, organisationId: number, features: FeatureFlags) => {
    const response = await api.put(`/auth/admin/organisations/${organisationId}/features`, { features }, {
      headers: { Authorization: `Bearer ${token}` }
    });
    return response.data;
  },

  createDepartment: async (token: string, name: string, organisation_id?: number | null) => {
    const response = await api.post('/auth/admin/departments', { name, organisation_id }, {
      headers: { Authorization: `Bearer ${token}` }
    });
    return response.data;
  },
  
  approveUser: async (token: string, userId: number) => {
    const response = await api.post(`/auth/admin/users/${userId}/approve`, {}, {
      headers: { Authorization: `Bearer ${token}` }
    });
    return response.data;
  },
  
  rejectUser: async (token: string, userId: number, deactivate?: boolean) => {
    const response = await api.post(`/auth/admin/users/${userId}/reject`, { deactivate }, {
      headers: { Authorization: `Bearer ${token}` }
    });
    return response.data;
  },
  
  updateUserRole: async (token: string, userId: number, role: 'management' | 'lecturer' | 'student') => {
    const response = await api.put(`/auth/admin/users/${userId}/role`, { role }, {
      headers: { Authorization: `Bearer ${token}` }
    });
    return response.data;
  },

  impersonateUser: async (token: string, userId: number) => {
    const response = await api.post(`/auth/admin/users/${userId}/impersonate`, {}, {
      headers: { Authorization: `Bearer ${token}` }
    });
    return response.data;
  },

  lockUser: async (token: string, userId: number, locked: boolean) => {
    const response = await api.put(`/auth/admin/users/${userId}/lock`, { locked }, {
      headers: { Authorization: `Bearer ${token}` }
    });
    return response.data;
  },

  deleteUser: async (token: string, userId: number) => {
    const response = await api.delete(`/auth/admin/users/${userId}`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    return response.data;
  },

  updateUserFeatures: async (
    token: string,
    userId: number,
    features: { assessment_creation?: boolean; content_creation?: boolean; download_results?: boolean; feedback_video?: boolean }
  ) => {
    const response = await api.put(`/auth/admin/users/${userId}/features`, { features }, {
      headers: { Authorization: `Bearer ${token}` }
    });
    return response.data;
  },

  updateUserOrganisation: async (token: string, userId: number, organisation_id: number | null) => {
    const response = await api.put(`/auth/admin/users/${userId}/organisation`, { organisation_id }, {
      headers: { Authorization: `Bearer ${token}` }
    });
    return response.data;
  },

  updateUserDepartment: async (token: string, userId: number, department_id: number | null) => {
    const response = await api.put(`/auth/admin/users/${userId}/department`, { department_id }, {
      headers: { Authorization: `Bearer ${token}` }
    });
    return response.data;
  }
};

// ─── Revision Tracking ──────────────────────────────────────────────────────

export interface RevisionCriterionChange {
  criterion: string;
  detail: string;
}

/** A piece of feedback on the previous revision, checked against what changed. */
export interface RevisionFeedbackCheck {
  id: number;
  location: string;
  comment: string;
  quote: string | null;
  status: 'addressed' | 'partly_addressed' | 'not_addressed' | null;
  note: string | null;
}

/** Sentence-level changes from the previous revision. */
export interface RevisionChangeBlock {
  before_context: string[];
  removed: string[];
  added: string[];
  after_context: string[];
}

export interface RevisionChanges {
  mode: 'identical' | 'diff' | 'rewrite';
  stats: { added: number; removed: number; unchanged: number; change_density: number };
  blocks: RevisionChangeBlock[];
  truncated: boolean;
}

export interface RevisionComparison {
  improved_criteria: RevisionCriterionChange[];
  regressed_criteria: RevisionCriterionChange[];
  unchanged_criteria: RevisionCriterionChange[];
  narrative_summary: string;
  key_improvement: string;
  key_remaining_issue: string;
  previous_feedback?: RevisionFeedbackCheck[];
  changes?: RevisionChanges;
  analysis_failed?: boolean;
}

export interface RevisionScore {
  criterion_name: string;
  points_awarded: number;
  max_points: number;
  feedback: string;
  confidence?: number;
}

/** An editing-check issue (spelling, grammar, ...), located by chapter. */
export interface EditingIssue {
  id: number;
  type?: string;
  error_type?: string;
  error_text: string;
  correction: string;
  explanation?: string;
  chapter?: string | null;
  section?: string | null;
  location?: string | null;
  page?: number | null;
}

/** Editing issues from the previous revision, checked against this one. */
export interface EditingComparison {
  type: 'editing';
  previous_revision: number | null;
  previous_total: number;
  corrected: number;
  changed: number;
  still_present: number;
  current_total: number;
  items: Array<{
    id: number;
    type: string;
    error_text: string;
    correction: string | null;
    chapter: string | null;
    location: string | null;
    status: 'corrected' | 'changed' | 'still_present';
  }>;
}

export type RevisionCheckType = 'full' | 'editing';

/** One row of "Improvements to be made". */
export interface ImprovementRow {
  id: number;
  section: string;
  issue: string;
  change: string;
  priority: 'high' | 'medium' | 'low';
  criterion: string | null;
}

/** The table once built, or its build status. */
export type ImprovementPlan =
  | { rows: ImprovementRow[]; generated_at: string; status?: undefined }
  | { status: 'generating'; started_at?: string; rows?: undefined }
  | { status: 'failed'; error?: string; rows?: undefined };

/** A long thesis marked chapter by chapter: the rubric as a checklist and where each item was met. */
export interface ChapterChecklistEvidence {
  part: string;
  status: 'met' | 'partly';
  quote: string;
  note?: string;
}

export interface ChapterChecklistItem {
  id: string;
  look_for: string;
  status: 'met' | 'partly' | 'not_found';
  found_in: string[];
  evidence: ChapterChecklistEvidence[];
}

export interface ChapterAssessment {
  generated_at?: string;
  parts: { title: string; characters: number; assessed: boolean; summary: string | null }[];
  checklist: { criterion: string; max_points: number; items: ChapterChecklistItem[] }[];
}

export interface RevisionSubmission {
  id: number;
  /** Unique in the series (used in URLs); draft_number counts drafts within the chapter. */
  revision_number: number;
  /** The chapter (track) this draft belongs to; null: the whole document. */
  track_id?: number | null;
  draft_number?: number;
  /** 'editing': language check only, no rubric marks (progress and total score are null). */
  check_type?: RevisionCheckType;
  /** Uploads are marked in the background: 'processing' until done, 'failed' with error_message. */
  status?: 'processing' | 'completed' | 'failed';
  error_message?: string | null;
  progress_score: number | null;
  overall_feedback: string;
  total_score: number | null;
  language_errors?: EditingIssue[];
  scores: RevisionScore[];
  corrections: unknown[];
  review_comments?: ReviewComment[] | null;
  improvement_plan?: ImprovementPlan | null;
  chapter_assessment?: ChapterAssessment | null;
  comparison: RevisionComparison | null;
  filename: string;
  uploaded_at: string;
}

/** A chapter of a series assessed chapter by chapter, with its own drafts. */
export interface RevisionTrack {
  id: number;
  name: string;
  position: number;
}

export interface RevisionSeries {
  id: number;
  name: string;
  student_name: string;
  /** Linked to the student's own account (they can see the series). */
  student_linked?: boolean;
  rubric_id: number;
  rubric_name: string;
  total_points: number;
  criteria?: unknown[];
  created_at: string;
}

export interface RevisionSeriesListItem extends RevisionSeries {
  revision_count: number;
  latest_progress: number;
  last_uploaded: string | null;
}

// Reviewer name: the author shown on PDF annotations and Word comments (default: the account name).
export interface ReviewerName {
  reviewer_name: string | null;
  default_name: string;
  effective: string;
}

export const reviewerAPI = {
  get: () => api.get<ReviewerName & { success: boolean }>('/reviewer'),
  set: (reviewerName: string | null) => api.post<ReviewerName & { success: boolean }>('/reviewer', { reviewer_name: reviewerName ?? '' })
};

// Add-on marketplace (organisation level; management, or the super admin for any organisation).
export type AddonStatus = 'available' | 'installing' | 'active' | 'needs_attention' | 'failed';

export interface AddonHealthResult {
  id: string;
  ok: boolean;
  message: string;
  fixed?: boolean;
  action?: boolean;
}

export interface AddonSetupQuestion {
  id: string;
  label: string;
  options: { value: string; label: string }[];
  default: string;
}

export type MonitoringLevel = 'none' | 'quiz' | 'test' | 'exam';

export interface AddonSetupCourse {
  id: number;
  name: string;
  code: string | null;
  assessments: string[];
  level: MonitoringLevel;
  reason: string;
}

export interface AddonSetupSuggestion {
  addon_ids: string[];
  questions: AddonSetupQuestion[];
  answers: Record<string, string>;
  reasons: Record<string, string>;
  courses?: AddonSetupCourse[];
  courses_with_rules?: number;
  ai: boolean;
  ai_error: string | null;
  level_labels: Record<MonitoringLevel, string>;
}

export interface AddonSetupInput {
  answers: Record<string, string>;
  courses?: { id: number; level: MonitoringLevel }[];
}

/** Who may use an added add-on: everyone, or chosen departments and lecturers. */
export interface AddonAccess {
  mode: 'everyone' | 'selected';
  department_ids: number[];
  user_ids: number[];
}

export interface MarketplacePeople {
  departments: { id: number; name: string }[];
  lecturers: { id: number; name: string; department_id: number | null }[];
}

export interface MarketplaceUsage {
  days: number;
  since: string;
  totals: { calls: number; errors: number; tokens: number; cost_usd: number };
  by_feature: { feature: string; name: string; calls: number; errors: number; tokens: number; cost_usd: number }[];
  by_user: { user_id: number | null; name: string; calls: number; cost_usd: number }[];
  daily: { date: string; calls: number; cost_usd: number }[];
}

export interface MarketplaceAddon {
  id: string;
  name: string;
  category: string;
  description: string;
  requires: string[];
  required_by: string[];
  setup_note: string | null;
  ai_use: string | null;
  setup_questions: AddonSetupQuestion[];
  course_plan: boolean;
  config: { answers: Record<string, string>; summary: string | null; applied_at: string | null } | null;
  access?: AddonAccess | null;
  status: AddonStatus;
  installed_at: string | null;
  health: { ok: boolean; results: AddonHealthResult[] } | null;
  checked_at: string | null;
}

export interface MarketplaceView {
  organisation_id: number | null;
  organisations?: { id: number; name: string }[];
  core: { id: string; name: string; description: string }[];
  addons: MarketplaceAddon[] | null;
}

export const marketplaceAPI = {
  get: (organisationId?: number | null) =>
    api.get<MarketplaceView>('/marketplace', { params: organisationId ? { organisation_id: organisationId } : undefined }),
  install: (addonId: string, organisationId?: number | null, setup?: AddonSetupInput) =>
    api.post<MarketplaceView & { installing: string[] }>(`/marketplace/${addonId}/install`, { organisation_id: organisationId ?? undefined, setup }),
  // Suggested setup answers; ai: true asks the AI, from management's description of the organisation.
  suggest: (addonId: string, organisationId: number | null, body: { mode: 'add' | 'configure'; description?: string; ai?: boolean; current?: Record<string, string> }) =>
    api.post<AddonSetupSuggestion>(`/marketplace/${addonId}/suggest`, { organisation_id: organisationId ?? undefined, ...body }),
  usage: (organisationId: number | null, days = 30) =>
    api.get<MarketplaceUsage>('/marketplace/usage', { params: { days, ...(organisationId ? { organisation_id: organisationId } : {}) } }),
  people: (organisationId: number | null) =>
    api.get<MarketplacePeople>('/marketplace/people', { params: organisationId ? { organisation_id: organisationId } : undefined }),
  setAccess: (addonId: string, organisationId: number | null, access: Pick<AddonAccess, 'mode'> & Partial<AddonAccess>) =>
    api.post<MarketplaceView & { access: AddonAccess }>(`/marketplace/${addonId}/access`, { organisation_id: organisationId ?? undefined, access }),
  configure: (addonId: string, organisationId: number | null, setup: AddonSetupInput) =>
    api.post<MarketplaceView & { summary: string | null }>(`/marketplace/${addonId}/configure`, { organisation_id: organisationId ?? undefined, setup }),
  remove: (addonId: string, organisationId?: number | null) =>
    api.post<MarketplaceView & { removed: string[] }>(`/marketplace/${addonId}/remove`, { organisation_id: organisationId ?? undefined }),
  check: (organisationId?: number | null) =>
    api.post<MarketplaceView>('/marketplace/check', { organisation_id: organisationId ?? undefined })
};

export const revisionsApi = {
  // Compare a revision with the previous one again (e.g. after a failed comparison).
  compareAgain: async (seriesId: number, revisionNumber: number) => {
    const response = await api.post<{ success: boolean; comparison: RevisionComparison }>(`/revisions/${seriesId}/revisions/${revisionNumber}/compare`);
    return response.data;
  },

  // Lecturers: questions about one revision (latest when revision_number is omitted).
  chat: async (seriesId: number, data: { question: string; history?: Array<{ role: string; content: string }>; revision_number?: number }) => {
    const response = await api.post<DocumentChatReply>(`/revisions/${seriesId}/chat`, data);
    return response.data;
  },

  createSeries: async (name: string, student_name: string, rubric_id: number) => {
    const response = await api.post('/revisions', { name, student_name, rubric_id });
    return response.data as { success: boolean; series: RevisionSeries };
  },

  listSeries: async () => {
    const response = await api.get('/revisions');
    return response.data as {
      series: RevisionSeriesListItem[];
      by_student: Record<string, RevisionSeriesListItem[]>;
    };
  },

  getSeriesDetail: async (id: number) => {
    const response = await api.get(`/revisions/${id}`);
    return response.data as { series: RevisionSeries; tracks?: RevisionTrack[]; revisions: RevisionSubmission[] };
  },

  // Edit a series. link_student: true re-links the student's account (matched by name), false unlinks.
  updateSeries: async (id: number, data: { name?: string; student_name?: string; rubric_id?: number; link_student?: boolean }) => {
    const response = await api.post<{ success: boolean; series: Pick<RevisionSeries, 'id' | 'name' | 'student_name' | 'rubric_id' | 'student_linked'>; link_requested: boolean; link_found: boolean }>(`/revisions/${id}/update`, data);
    return response.data;
  },

  // Delete one revision (its marking and file); the next draft's comparison is cleared.
  deleteRevision: async (seriesId: number, revisionNumber: number) => {
    const response = await api.post<{ success: boolean }>(`/revisions/${seriesId}/revisions/${revisionNumber}/delete`);
    return response.data;
  },

  // Chapters (assessing chapter by chapter).
  createTrack: async (seriesId: number, name: string) => {
    const response = await api.post<{ success: boolean; track: RevisionTrack }>(`/revisions/${seriesId}/tracks`, { name });
    return response.data;
  },
  renameTrack: async (seriesId: number, trackId: number, name: string) => {
    const response = await api.post<{ success: boolean }>(`/revisions/${seriesId}/tracks/${trackId}/update`, { name });
    return response.data;
  },
  deleteTrack: async (seriesId: number, trackId: number) => {
    const response = await api.post<{ success: boolean; deleted_revisions: number }>(`/revisions/${seriesId}/tracks/${trackId}/delete`);
    return response.data;
  },

  uploadRevision: async (seriesId: number, file: File, onProgress?: (pct: number) => void, checkType: RevisionCheckType = 'full', trackId: number | null = null) => {
    const form = new FormData();
    form.append('check_type', checkType);
    if (trackId != null) form.append('track_id', String(trackId));
    form.append('file', file);
    const response = await api.post(`/revisions/${seriesId}/upload`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
      onUploadProgress: onProgress
        ? (e) => { if (e.total) onProgress(Math.round((e.loaded / e.total) * 100)); }
        : undefined
    });
    // Returns at once; the revision is then processed in the background.
    return response.data as {
      success: boolean;
      status: 'processing';
      check_type: RevisionCheckType;
      revision_number: number;
      track_id: number | null;
      revision_submission_id: number;
    };
  },

  // Build (or rebuild) the "Improvements to be made" table; it is built in the background.
  buildImprovements: async (seriesId: number, revisionNumber: number) => {
    const response = await api.post<{ success: boolean; improvement_plan: ImprovementPlan }>(`/revisions/${seriesId}/revisions/${revisionNumber}/improvements`);
    return response.data;
  },

  // Preview pane for an uploaded draft (a PDF, or JSON text for other documents).
  previewDocument: (seriesId: number, revisionNumber: number) =>
    api.get<Blob>(`/revisions/${seriesId}/revisions/${revisionNumber}/document`, { responseType: 'blob' }),

  // Run a failed or interrupted revision again from its stored file.
  retryRevision: async (seriesId: number, revisionNumber: number) => {
    const response = await api.post<{ success: boolean; status: 'processing' }>(`/revisions/${seriesId}/revisions/${revisionNumber}/retry`);
    return response.data;
  },

  deleteSeries: async (id: number) => {
    // POST: the production proxy blocks DELETE requests.
    const response = await api.post(`/revisions/${id}/delete`);
    return response.data as { success: boolean };
  }
};

export interface UserSession {
  id: number;
  user_id: number;
  email: string;
  name: string | null;
  role: string;
  organisation_name: string | null;
  ip_address: string | null;
  user_agent: string | null;
  logged_in_at: string;
  last_seen_at: string;
}

export const sessionsApi = {
  getSessions: async () => {
    const response = await api.get('/auth/admin/sessions');
    return response.data as { sessions: UserSession[] };
  },

  revokeSession: async (id: number) => {
    const response = await api.delete(`/auth/admin/sessions/${id}`);
    return response.data as { success: boolean };
  }
};

export default api;

export interface PrivacyStatus {
  current_version: string;
  accepted_at: string | null;
  accepted_version: string | null;
  needs_acceptance: boolean;
}

export const privacyAPI = {
  status: () => api.get<{ success: boolean } & PrivacyStatus>('/privacy/status'),
  accept: () => api.post<{ success: boolean } & PrivacyStatus>('/privacy/accept'),
  downloadMyData: () => api.get('/privacy/my-data', { responseType: 'blob' }),
  createRequest: (type: 'erasure' | 'correction' | 'objection', details: string) =>
    api.post<{ success: boolean; message: string }>('/privacy/requests', { type, details }),
};
