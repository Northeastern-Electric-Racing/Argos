import { LineKind, Timing } from 'src/utils/types.utils';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const baseURL = (window as any).__env?.BACKEND_URL;

/* Datatypes */
const getAllDatatypes = () => `${baseURL}/datatypes`;

/* Systems */
const getAllSystems = () => `${baseURL}/systems`;

/* Data */
const getDataByDataTypeNameAndRunId = (dataTypeName: string, runId: number) =>
  `${baseURL}/data/${encodeURIComponent(dataTypeName)}/${runId}`;

const getDataByDataTypeNameAndTiming = (dataTypeName: string, timing: Timing) =>
  `${baseURL}/data/${encodeURIComponent(dataTypeName)}?time=${timing.time}&before=${timing.before}&after=${timing.after}`;

/* Runs */
const getRunById = (id: number) => `${baseURL}/runs/${id}`;
const getAllRuns = () => `${baseURL}/runs`;
const getLatestRun = () => `${baseURL}/runs/latest`;
const startNewRun = () => `${baseURL}/runs/new`;
const startNewRunWithData = (driver: string, location: string, notes: string) =>
  `${baseURL}/runs/new/${driver}/${location}/${notes}`;
const updateRun = (id: number, driver: string, location: string, notes: string) =>
  `${baseURL}/runs/update/${id}/${driver}/${location}/${notes}`;

/* Videos */
const getAllVideos = () => `${baseURL}/videos`;
const getVideo = (fileName: string) => `${getAllVideos()}/${encodeURIComponent(fileName)}`;

/* Car Commands */
const carCommandConfig = (key: string, values: number[]) =>
  `${baseURL}/config/set/${key}?${values.map((value) => `data=${value}`).join('&')}`;

/* Rules — client id travels in the X-Client-Id header, not the path */
const getRulesWithSubscriptionStatus = () => `${baseURL}/rules/subscription-status`;
const addRule = () => `${baseURL}/rules/add`;
const deleteRule = (ruleId: string) => `${baseURL}/rules/delete/${ruleId}`;
const editRule = (ruleId: string) => `${baseURL}/rules/edit/${ruleId}`;
const subscribeToRule = () => `${baseURL}/rules/subscribe`;
const unsubscribeFromRule = () => `${baseURL}/rules/unsubscribe`;

/* Tracks */
const addTrack = () => `${baseURL}/tracks/add`;
const editTrackLine = (id: number, kind: LineKind) => `${baseURL}/tracks/edit/${id}/${kind}`;
const deleteTrack = (id: number) => `${baseURL}/tracks/delete/${id}`;

/* Saved graphs */
const listSavedGraphs = () => `${baseURL}/graphs`;
const viewSavedLines = (columns: number, windows: string[]) =>
  `${baseURL}/graphs/view?columns=${columns}${windows.map((window) => `&window=${window}`).join('')}`;
const saveRecordedGraph = () => `${baseURL}/graphs/add/recorded`;
const importSavedGraph = () => `${baseURL}/graphs/add`;
const exportSavedGraph = (id: number) => `${baseURL}/graphs/export/${id}`;
const deleteSavedGraph = (id: number) => `${baseURL}/graphs/delete/${id}`;

/* Trace */
const getTrace = (runId: number) => `${baseURL}/trace/${runId}`;

/* Authentication */
const authenticate = () => `${baseURL}/authenticate`;

/* Scylla Settings */
const scyllaSettings = () => `${baseURL}/scylla/get_settings`;
const enableUpload = () => `${baseURL}/scylla/upload/enable`;
const disableUpload = () => `${baseURL}/scylla/upload/disable`;
const setBatchTime = (batchTime: number) => `${baseURL}/scylla/batch_time/${batchTime}`;
const setRateLimitMode = (mode: number) => `${baseURL}/scylla/ratelimit_mode/${mode}`;
const setRateLimitTime = (time: number) => `${baseURL}/scylla/static_ratelimit_time/${time}`;
const setDiscardPercentage = (percentage: number) => `${baseURL}/scylla/socket_discard_percent/${percentage}`;

export const urls = {
  getAllDatatypes,

  getAllSystems,

  getDataByDataTypeNameAndRunId,
  getDataByDataTypeNameAndTiming,

  getAllRuns,
  getLatestRun,
  getRunById,
  startNewRun,
  startNewRunWithData,
  updateRun,

  getAllVideos,
  getVideo,

  carCommandConfig,

  getRulesWithSubscriptionStatus,
  addRule,
  deleteRule,
  editRule,
  subscribeToRule,
  unsubscribeFromRule,

  addTrack,
  editTrackLine,
  deleteTrack,

  listSavedGraphs,
  viewSavedLines,
  saveRecordedGraph,
  importSavedGraph,
  exportSavedGraph,
  deleteSavedGraph,

  getTrace,

  authenticate,

  scyllaSettings,
  enableUpload,
  disableUpload,
  setBatchTime,
  setRateLimitMode,
  setRateLimitTime,
  setDiscardPercentage
};
