import { initStudio, loadNotes, openNotesStudio } from "./notes-studio.js";

const state = {
  tasks: [],
  selectedTaskId: null,
  taskProfileFilter: "all",
  loadedOutbox: [],
  loadedRuns: [],
  loadedNotificationHistory: [],
  notificationPreview: null,
  personas: [],
  activePersonaId: null,
  personaAgents: [],
  selectedPersonaAgentId: "",
  openClawSoul: "",
  openClawAgentId: "",
  openClawWorkspaceDir: "",
  auditEntries: [],
  auditFilters: { query: "", action: "all", result: "all", page: 1, pageSize: 20 },
  aiReviewTasks: [],
  modelConfigs: [],
  personaAiEnabled: false,
  personaAiProvider: "model_config",
  personaAiModelConfigId: "",
  personaAiModel: "",
  modelApiKeys: {},
  authRequired: false,
  authenticated: false,
  csrfToken: "",
  config: null,
  previewPersonaId: "",
  previewPersonaSoul: "",
  historyPersonaId: "",
  personaHistoryById: {},
  personaSearch: "",
  health: null,
  activeView: "overview",
  activeTaskTab: "detail",
  editingTaskId: null,
  runningTaskIds: new Set(),
  monitorDrafts: [],
  notificationMessageParts: [""],
  fetchedModelNames: [],
  modelRows: [""],
  notes: [],
  selectedNoteId: null,
  currentNote: null,
  notesPlatformFilter: "all",
  notesSearchQuery: "",
  studioCurrentTimeSeconds: 0,
};

const localModelApiKeyPrefix = "watchtower:model-api-key:";
const localPersonaTranslateSettingsKey = "watchtower:persona-translate-settings";
const localPersonaPromptTemplatesKey = "watchtower:persona-prompt-templates";
const defaultPersonaTranslateSettings = {
  chunkChars: 1800,
  timeoutSeconds: 60,
  maxTokens: 8000,
  retryOnLength: true,
};
const defaultAgentsPriorityPrompt = `## 人设优先级与工具边界

- 角色身份、称呼关系、说话风格、语气、语言风格和情绪表达以 \`SOUL.md\` 为准。
- \`AGENTS.md\` 只记录当前 Agent 的工作方式、工具使用、MCP/Skill 调用、安全边界、审批规则和任务处理流程。
- 如果 \`AGENTS.md\` 中的工作说明和 \`SOUL.md\` 在角色身份、用户关系、称呼、语气或语言风格上冲突，优先遵从 \`SOUL.md\`。
- 工具权限、安全边界、需要用户确认的操作、真实外部操作规则和 Watchtower MCP 语义仍以 \`AGENTS.md\` 为准，不应被角色卡人格覆盖。`;
const defaultUserPriorityPrompt = `## 人设与用户偏好优先级

<!-- observed: 2026-08-31 | status: active -->
- \`USER.md\` 只记录用户的稳定偏好、称呼习惯、长期资料和当前项目上下文。

<!-- observed: 2026-08-31 | status: active -->
- 如果 \`USER.md\` 和 \`SOUL.md\` 在角色身份、用户关系、称呼、语气、说话风格或语言使用上冲突，优先遵从 \`SOUL.md\`；如果用户在当前对话中明确要求另一种语言或风格，则优先遵从用户当前要求。

<!-- observed: 2026-08-31 | status: active -->
- 保留用户对安全、隐私、项目推进、工具使用和确认流程的稳定偏好；这些偏好不应被角色卡人格覆盖。`;
let translationProgressTimer = null;
let activeExpandedTextarea = null;

const sourceCatalog = {
  "agent-reach:xiaohongshu": {
    label: "小红书",
    help: "适合监控搜索词、话题、公开主页、笔记详情和评论；详情/评论只保存干净笔记 ID，不保存 xsec_token 链接。",
    targetTypes: [
      { value: "search", label: "关键词搜索", prefix: "search:", placeholder: "例如 柔造码", help: "监控搜索结果里的新笔记；筛选关键词用于在结果里再做二次过滤。" },
      { value: "topic", label: "话题", prefix: "topic:", placeholder: "例如 #柔造码 或 柔造码", help: "监控话题相关的新笔记；可配合筛选关键词只通知更精确的内容。" },
      { value: "user", label: "博主主页", prefix: "user:", placeholder: "例如 1588594112 或公开主页链接", help: "监控某个公开博主的新内容；可配合筛选关键词只通知指定主题。" },
      { value: "note", label: "指定笔记详情", prefix: "note:", placeholder: "例如 66abcdef1234567890abcdef", help: "读取单篇笔记详情；只接受 24 位笔记 ID。" },
      { value: "comments", label: "指定笔记评论", prefix: "comments:", placeholder: "例如 66abcdef1234567890abcdef", help: "读取单篇笔记评论；只接受 24 位笔记 ID。" },
    ],
  },
  "agent-reach:bilibili": {
    label: "B站",
    help: "适合监控搜索词、热门、排行榜、视频详情或 UP 主投稿。",
    targetTypes: [
      { value: "search", label: "搜索关键词", prefix: "search:", placeholder: "例如 AI", help: "监控 B站搜索结果里的新视频。" },
      { value: "hot", label: "热门视频", fixed: "hot", placeholder: "无需填写", help: "监控 B站热门榜。" },
      { value: "ranking", label: "排行榜", fixed: "ranking", placeholder: "无需填写", help: "监控 B站排行榜。" },
      { value: "video", label: "视频详情", prefix: "video:", placeholder: "例如 BV1xx411c7mD", help: "监控某个视频详情是否变化。" },
      { value: "user-videos", label: "UP 主投稿", prefix: "user-videos:", placeholder: "例如 8047632", help: "监控某个 UP 主的新投稿。" },
    ],
  },
  "agent-reach:github": {
    label: "GitHub",
    help: "适合监控开源项目发布、Issue、PR、Action 或仓库公开活动。",
    targetTypes: [
      { value: "repo", label: "仓库活动", prefix: "", placeholder: "例如 openai/openai-node", help: "监控仓库公开活动。" },
      { value: "releases", label: "版本发布", prefix: "releases:", placeholder: "例如 openai/openai-node", help: "监控新版本发布。" },
      { value: "issues", label: "Issue", prefix: "issues:", placeholder: "例如 openai/openai-node", help: "监控新 Issue。" },
      { value: "prs", label: "PR", prefix: "prs:", placeholder: "例如 openai/openai-node", help: "监控新 Pull Request。" },
      { value: "actions", label: "Actions", prefix: "actions:", placeholder: "例如 openai/openai-node", help: "监控工作流运行记录。" },
    ],
  },
  "agent-reach:youtube": {
    label: "YouTube",
    help: "适合监控搜索结果或公开视频/频道/播放列表链接；当前通过本机 yt-dlp 读取。",
    targetTypes: [
      { value: "search", label: "搜索关键词", prefix: "search:", placeholder: "例如 OpenAI", help: "监控 YouTube 搜索结果。" },
      { value: "url", label: "视频/频道/播放列表链接", prefix: "", placeholder: "例如 https://www.youtube.com/@OpenAI", help: "监控公开 YouTube 链接。" },
    ],
  },
  "agent-reach:rss": {
    label: "网站与新闻订阅",
    help: "RSS/Atom 是很多网站、博客、新闻、播客、论坛提供的订阅格式；用户不用懂 RSS，只要粘贴订阅链接即可。",
    targetTypes: [
      { value: "feed", label: "订阅链接", prefix: "", placeholder: "例如 https://www.v2ex.com/index.xml", help: "监控网站订阅源的新内容。" },
    ],
  },
  "agent-reach:web": {
    label: "普通网页变化",
    help: "适合监控公告页、产品页、价格页、文档页是否出现新内容或变化。",
    targetTypes: [
      { value: "url", label: "网页链接", prefix: "", placeholder: "例如 https://example.com/", help: "抓取网页正文并做变化检测。" },
    ],
  },
  "agent-reach:v2ex": {
    label: "V2EX",
    help: "适合监控 V2EX 热门、节点或公开 API 链接。",
    targetTypes: [
      { value: "hot", label: "热门", fixed: "hot", placeholder: "无需填写", help: "监控 V2EX 热门主题。" },
      { value: "node", label: "节点", prefix: "node:", placeholder: "例如 python", help: "监控某个 V2EX 节点。" },
      { value: "api", label: "API 链接", prefix: "", placeholder: "例如 https://www.v2ex.com/api/topics/hot.json", help: "监控 V2EX 公开 API。" },
    ],
  },
  "agent-reach:twitter": {
    label: "Twitter / X",
    help: "已接入只读命令包装，但真实运行通常需要本机账号登录状态；暂不读取或保存 Cookie。",
    targetTypes: [
      { value: "search", label: "搜索关键词", prefix: "search:", placeholder: "例如 OpenAI", help: "搜索相关推文。" },
      { value: "profile", label: "账号主页", prefix: "profile:", placeholder: "例如 openai", help: "读取公开账号主页。" },
      { value: "timeline", label: "时间线", prefix: "timeline:", placeholder: "例如 openai", help: "读取账号时间线。" },
      { value: "trending", label: "趋势", fixed: "trending", placeholder: "无需填写", help: "读取趋势列表。" },
    ],
  },
  "agent-reach:reddit": {
    label: "Reddit",
    help: "适合监控搜索、社区热门、用户发帖或评论；真实运行可能受网络和登录状态影响。",
    targetTypes: [
      { value: "search", label: "搜索关键词", prefix: "search:", placeholder: "例如 AI agents", help: "搜索 Reddit 内容。" },
      { value: "subreddit", label: "社区", prefix: "subreddit:", placeholder: "例如 LocalLLaMA", help: "监控某个 subreddit。" },
      { value: "hot", label: "热门", fixed: "hot", placeholder: "无需填写", help: "读取热门内容。" },
      { value: "user-posts", label: "用户发帖", prefix: "user-posts:", placeholder: "例如 username", help: "读取用户公开发帖。" },
    ],
  },
  "agent-reach:facebook": {
    label: "Facebook",
    help: "已接入只读命令包装；真实运行通常需要用户自己登录确认，暂不自动处理账号授权。",
    targetTypes: [
      { value: "search", label: "搜索", prefix: "search:", placeholder: "例如 brand name", help: "搜索公开内容。" },
      { value: "profile", label: "主页", prefix: "profile:", placeholder: "例如 页面名或链接", help: "读取公开主页。" },
      { value: "feed", label: "信息流", fixed: "feed", placeholder: "无需填写", help: "读取当前账号可见信息流。" },
      { value: "groups", label: "小组", prefix: "groups:", placeholder: "例如 小组名或链接", help: "读取小组列表或内容。" },
    ],
  },
  "agent-reach:instagram": {
    label: "Instagram",
    help: "已接入只读命令包装；真实运行通常依赖本机登录状态。",
    targetTypes: [
      { value: "search", label: "搜索", prefix: "search:", placeholder: "例如 brand", help: "搜索公开内容。" },
      { value: "user", label: "账号", prefix: "user:", placeholder: "例如 openai", help: "读取公开账号内容。" },
      { value: "explore", label: "探索", fixed: "explore", placeholder: "无需填写", help: "读取探索内容。" },
    ],
  },
  "agent-reach:xueqiu": {
    label: "雪球",
    help: "适合监控股票、热榜、评论和搜索；真实运行可能需要账号状态或网络条件。",
    targetTypes: [
      { value: "search", label: "搜索关键词", prefix: "search:", placeholder: "例如 人工智能", help: "搜索雪球内容。" },
      { value: "stock", label: "股票", prefix: "stock:", placeholder: "例如 SH600519", help: "读取股票信息。" },
      { value: "hot", label: "热榜", fixed: "hot", placeholder: "无需填写", help: "读取雪球热榜。" },
      { value: "comments", label: "评论", prefix: "comments:", placeholder: "例如 SH600519", help: "读取股票评论。" },
    ],
  },
  "agent-reach:douyin": {
    label: "抖音",
    help: "适合监控公开搜索、话题、活动或指定用户视频；真实运行通常依赖本机账号/浏览器状态。",
    targetTypes: [
      { value: "search", label: "搜索关键词", prefix: "search:", placeholder: "例如 AI 工具", help: "搜索相关抖音视频。" },
      { value: "hashtag", label: "话题", prefix: "hashtag:", placeholder: "例如 AI工具", help: "读取话题搜索/热点词相关内容。" },
      { value: "user-videos", label: "用户视频", prefix: "user-videos:", placeholder: "例如 sec_uid", help: "读取指定用户公开视频列表。" },
      { value: "activities", label: "官方活动", fixed: "activities", placeholder: "无需填写", help: "读取公开活动列表。" },
      { value: "collections", label: "合集", fixed: "collections", placeholder: "无需填写", help: "读取当前可见合集列表。" },
    ],
  },
  "agent-reach:taobao": {
    label: "淘宝商品页",
    help: "第一版只监控公开商品页/店铺页文字变化，用于发现上架、价格或库存文案变化；不登录、不下单、不支付。",
    targetTypes: [
      { value: "url", label: "商品/店铺链接", prefix: "", placeholder: "例如 https://item.taobao.com/item.htm?id=...", help: "监控公开页面变化。" },
    ],
  },
  "agent-reach:tmall": {
    label: "天猫商品页",
    help: "第一版只监控公开商品页文字变化；不登录、不下单、不支付。",
    targetTypes: [
      { value: "url", label: "商品链接", prefix: "", placeholder: "例如 https://detail.tmall.com/item.htm?id=...", help: "监控公开页面变化。" },
    ],
  },
  "agent-reach:weidian": {
    label: "微店商品页",
    help: "第一版只监控公开商品页/店铺页文字变化；不登录、不下单、不支付。",
    targetTypes: [
      { value: "url", label: "商品/店铺链接", prefix: "", placeholder: "例如 https://weidian.com/item.html?itemID=...", help: "监控公开页面变化。" },
    ],
  },
  "agent-reach:douyin-shop": {
    label: "抖音商城/商品页",
    help: "第一版只监控公开商品页或活动页变化；不登录、不下单、不支付。",
    targetTypes: [
      { value: "url", label: "商品/活动链接", prefix: "", placeholder: "例如 https://haohuo.jinritemai.com/...", help: "监控公开页面变化。" },
    ],
  },
};

const notificationLabels = {
  noop: "仅记录，不通知",
  in_app: "Web 站内信 / 通知中心",
  webhook: "自定义 Webhook 机器人",
  bark: "Bark 手机推送",
  weixin: "微信提醒我",
};

const aiStrategyLabels = {
  rules_only: "只用关键词规则",
  ai_on_suspect: "命中后再让 AI 判断",
  ai_on_new_item: "每条新内容都让 AI 判断",
};

const aiReviewModeLabels = {
  balanced: "平衡",
  strict: "严格",
  loose: "宽松",
};

const aiReviewOnErrorLabels = {
  hold: "先保留，暂不通知",
  send_by_rules: "按关键词结果通知",
};

const defaultAiReviewInstructions = `你是 Watchtower 的内容审核助手。请根据下面规则判断监控内容是否应该通知用户。

需要通过的内容：
- 明确包含用户关注的关键词、暗号、上新、放货、补货、预约、链接、二维码或相关线索。
- 表达比较隐晦但和任务目标高度相关时，也应该通过。

不要通过的内容：
- 广告、无关讨论、重复内容、泛泛提及关键词但没有实际价值的内容。
- 只有情绪表达、闲聊，或无法判断与任务目标相关的内容。

判断时重点参考标题、正文、作者、发布时间、链接、图片文字提取结果和评论摘要。
只根据已有内容判断，不要编造没有出现的信息。`;

const runStatusLabels = {
  ok: "正常",
  error: "失败",
  skipped: "跳过",
};

const taskProfileLabels = {
  test: "测试任务",
  production: "正式任务",
};

const sourceSelect = document.querySelector("#sourceType");
const targetTypeSelect = document.querySelector("#targetType");
const taskForm = document.querySelector("#taskForm");
const taskList = document.querySelector("#taskList");
const taskCount = document.querySelector("#taskCount");
const taskProfileFilter = document.querySelector("#taskProfileFilter");
const summary = document.querySelector("#summary");
const lastUpdated = document.querySelector("#lastUpdated");
const statusBanner = document.querySelector("#statusBanner");
const formStatus = document.querySelector("#formStatus");
const taskFormTitle = document.querySelector("#taskFormTitle");
const taskFormSubtitle = document.querySelector("#taskFormSubtitle");
const submitTaskBtn = document.querySelector("#submitTaskBtn");
const taskSavePreview = document.querySelector("#taskSavePreview");
const backToTaskBtn = document.querySelector("#backToTaskBtn");
const backOverviewBtn = document.querySelector("#backOverviewBtn");
const editSelectedTaskBtn = document.querySelector("#editSelectedTaskBtn");
const detailTitle = document.querySelector("#detailTitle");
const detailBody = document.querySelector("#detailBody");
const outboxList = document.querySelector("#outboxList");
const notificationPreview = document.querySelector("#notificationPreview");
const runList = document.querySelector("#runList");
const sourceHelp = document.querySelector("#sourceHelp");
const targetHelp = document.querySelector("#targetHelp");
const notificationHelp = document.querySelector("#notificationHelp");
const notificationTargetWrap = document.querySelector("#notificationTargetWrap");
const targetInput = taskForm.elements.target;
const monitorList = document.querySelector("#monitorList");
const addMonitorBtn = document.querySelector("#addMonitorBtn");
const personaForm = document.querySelector("#personaForm");
const personaSummary = document.querySelector("#personaSummary");
const personaAgentBanner = document.querySelector("#personaAgentBanner");
const personaStatus = document.querySelector("#personaStatus");
const personaList = document.querySelector("#personaList");
const personaExport = document.querySelector("#personaExport");
const personaSearchInput = document.querySelector("#personaSearchInput");
const personaAgentSelect = document.querySelector("#personaAgentSelect");
const personaModal = document.querySelector("#personaModal");
const personaDialogTitle = document.querySelector("#personaDialogTitle");
const addPersonaBtn = document.querySelector("#addPersonaBtn");
const closePersonaModalBtn = document.querySelector("#closePersonaModalBtn");
const importCardIntoPersonaBtn = document.querySelector("#importCardIntoPersonaBtn");
const translatePersonaBtn = document.querySelector("#translatePersonaBtn");
const characterCardStatus = document.querySelector("#characterCardStatus");
const cardFileInput = personaForm.elements.cardFile;
const cardFileName = document.querySelector("#cardFileName");
const translationEstimate = document.querySelector("#translationEstimate");
const translationProgress = document.querySelector("#translationProgress");
const translationProgressBar = document.querySelector("#translationProgressBar");
const translationProgressText = document.querySelector("#translationProgressText");
const translationStatus = document.querySelector("#translationStatus");
const editAgentPersonaBtn = document.querySelector("#editAgentPersonaBtn");
const agentPersonaModal = document.querySelector("#agentPersonaModal");
const agentPersonaForm = document.querySelector("#agentPersonaForm");
const agentPersonaStatus = document.querySelector("#agentPersonaStatus");
const agentPersonaDialogTitle = document.querySelector("#agentPersonaDialogTitle");
const agentPersonaDialogSubtitle = document.querySelector("#agentPersonaDialogSubtitle");
const closeAgentPersonaModalBtn = document.querySelector("#closeAgentPersonaModalBtn");
const saveAgentPersonaBtn = document.querySelector("#saveAgentPersonaBtn");
const appendAgentsPriorityPromptBtn = document.querySelector("#appendAgentsPriorityPromptBtn");
const appendUserPriorityPromptBtn = document.querySelector("#appendUserPriorityPromptBtn");
const agentsPriorityTemplate = document.querySelector("#agentsPriorityTemplate");
const userPriorityTemplate = document.querySelector("#userPriorityTemplate");
const resetPriorityTemplatesBtn = document.querySelector("#resetPriorityTemplatesBtn");
const textEditorModal = document.querySelector("#textEditorModal");
const textEditorTitle = document.querySelector("#textEditorTitle");
const textEditorSubtitle = document.querySelector("#textEditorSubtitle");
const textEditorTextarea = document.querySelector("#textEditorTextarea");
const textEditorStatus = document.querySelector("#textEditorStatus");
const closeTextEditorModalBtn = document.querySelector("#closeTextEditorModalBtn");
const personaAiEnabled = document.querySelector("#personaAiEnabled");
const personaAiProvider = document.querySelector("#personaAiProvider");
const personaAiSettings = document.querySelector("#personaAiSettings");
const personaAiModelConfig = document.querySelector("#personaAiModelConfig");
const personaAiModel = document.querySelector("#personaAiModel");
const personaAiStatus = document.querySelector("#personaAiStatus");
const loginPanel = document.querySelector("#loginPanel");
const loginForm = document.querySelector("#loginForm");
const loginStatus = document.querySelector("#loginStatus");
const appContent = document.querySelector("#appContent");
const configBanner = document.querySelector("#configBanner");
const auditList = document.querySelector("#auditList");
const auditTitle = document.querySelector("#auditTitle");
const auditSearchInput = document.querySelector("#auditSearchInput");
const auditActionFilter = document.querySelector("#auditActionFilter");
const auditResultFilter = document.querySelector("#auditResultFilter");
const auditPager = document.querySelector("#auditPager");
const notificationHistoryList = document.querySelector("#notificationHistoryList");
const viewPanels = [...document.querySelectorAll("[data-view]")];
const navItems = [...document.querySelectorAll("[data-view-target]")];
const taskTabs = [...document.querySelectorAll("[data-task-tab]")];
const taskTabPanels = [...document.querySelectorAll("[data-task-tab-panel]")];
const taskTabOutboxCount = document.querySelector("#taskTabOutboxCount");
const navOverviewCount = document.querySelector("#navOverviewCount");
const navAuditCount = document.querySelector("#navAuditCount");
const navPersonaCount = document.querySelector("#navPersonaCount");
const navAiReviewCount = document.querySelector("#navAiReviewCount");
const navModelConfigCount = document.querySelector("#navModelConfigCount");
const navNotesCount = document.querySelector("#navNotesCount");
const reviewPanelBtn = document.querySelector("#reviewPanelBtn");
const addAiReviewTaskBtn = document.querySelector("#addAiReviewTaskBtn");
const aiReviewPanel = document.querySelector("#aiReviewPanel");
const aiReviewTitle = document.querySelector("#aiReviewTitle");
const aiReviewSummary = document.querySelector("#aiReviewSummary");
const aiReviewTaskModal = document.querySelector("#aiReviewTaskModal");
const aiReviewDialogTitle = document.querySelector("#aiReviewDialogTitle");
const aiReviewTaskForm = document.querySelector("#aiReviewTaskForm");
const aiReviewTaskChoices = document.querySelector("#aiReviewTaskChoices");
const aiReviewTaskDropdown = document.querySelector("#aiReviewTaskDropdown");
const aiReviewTaskDropdownSummary = document.querySelector("#aiReviewTaskDropdownSummary");
const aiReviewSelectedTasks = document.querySelector("#aiReviewSelectedTasks");
const aiReviewTaskStatus = document.querySelector("#aiReviewTaskStatus");
const aiReviewProvider = document.querySelector("#aiReviewProvider");
const aiReviewModelConfigWrap = document.querySelector("#aiReviewModelConfigWrap");
const aiReviewModelConfig = document.querySelector("#aiReviewModelConfig");
const aiReviewModelWrap = document.querySelector("#aiReviewModelWrap");
const aiReviewModel = document.querySelector("#aiReviewModel");
const aiReviewModelHelp = document.querySelector("#aiReviewModelHelp");
const modelConfigForm = document.querySelector("#modelConfigForm");
const modelConfigList = document.querySelector("#modelConfigList");
const modelConfigTitle = document.querySelector("#modelConfigTitle");
const modelConfigStatus = document.querySelector("#modelConfigStatus");
const modelConfigSummary = document.querySelector("#modelConfigSummary");
const modelConfigModal = document.querySelector("#modelConfigModal");
const modelConfigDialogTitle = document.querySelector("#modelConfigDialogTitle");
const modelProviderHelp = document.querySelector("#modelProviderHelp");
const modelFetchSummary = document.querySelector("#modelFetchSummary");
const modelRowList = document.querySelector("#modelRowList");
const modelConfigTestStatus = document.querySelector("#modelConfigTestStatus");
const notificationBatchMode = document.querySelector("#notificationBatchMode");
const notificationBatchCountWrap = document.querySelector("#notificationBatchCountWrap");
const notificationBatchWindowWrap = document.querySelector("#notificationBatchWindowWrap");
const notificationDeliveryMode = document.querySelector("#notificationDeliveryMode");
const singleTemplateWrap = document.querySelector("#singleTemplateWrap");
const splitTemplateWrap = document.querySelector("#splitTemplateWrap");
const notificationPartList = document.querySelector("#notificationPartList");
const addNotificationPartBtn = document.querySelector("#addNotificationPartBtn");

document.querySelector("#refreshBtn").addEventListener("click", () => refresh());
document.querySelector("#backupBtn")?.addEventListener("click", () => backupDataNow());
document.querySelector("#runDueBtn")?.addEventListener("click", () => runDue());
document.querySelector("#openUnpromptedFromLibraryBtn")?.addEventListener("click", () => setActiveView("unprompted"));
document.querySelector("#reviewBtn")?.addEventListener("click", () => runAiReview());
reviewPanelBtn?.addEventListener("click", () => runAiReview());
addAiReviewTaskBtn?.addEventListener("click", () => openAiReviewTaskModal());
document.querySelector("#clearFormBtn")?.addEventListener("click", () => clearForm());
backOverviewBtn?.addEventListener("click", () => setActiveView("overview"));
backToTaskBtn?.addEventListener("click", () => setActiveView("overview"));
if (editSelectedTaskBtn) {
  editSelectedTaskBtn.addEventListener("click", () => {
    const task = selectedTask();
    if (task) fillForm(task);
  });
}
taskProfileFilter.addEventListener("change", () => {
  state.taskProfileFilter = taskProfileFilter.value;
  renderTasks();
});
sourceSelect.addEventListener("change", () => {
  updateTargetTypeOptions();
  resetMonitorDraftsForSource();
});
targetTypeSelect.addEventListener("change", () => updateTargetField());
addMonitorBtn.addEventListener("click", () => addMonitorDraft());
taskForm.elements.notificationChannel.addEventListener("change", () => updateNotificationUi());
notificationDeliveryMode.addEventListener("change", () => updateNotificationTemplateUi());
notificationBatchMode.addEventListener("change", () => updateNotificationBatchUi());
addNotificationPartBtn.addEventListener("click", () => addNotificationPart());
taskForm.addEventListener("submit", (event) => submitTask(event));
taskForm.addEventListener("input", () => updateTaskSavePreview());
taskForm.addEventListener("change", () => updateTaskSavePreview());
aiReviewTaskForm.addEventListener("submit", (event) => submitAiReviewTask(event));
document.querySelector("#closeAiReviewTaskModalBtn").addEventListener("click", () => closeAiReviewTaskModal());
aiReviewProvider.addEventListener("change", () => updateAiReviewModelUi());
aiReviewModelConfig.addEventListener("change", () => updateAiReviewModelUi());
aiReviewTaskModal.addEventListener("click", (event) => {
  if (event.target === aiReviewTaskModal) closeAiReviewTaskModal();
});
modelConfigForm.addEventListener("submit", (event) => submitModelConfig(event));
document.querySelector("#addModelConfigBtn").addEventListener("click", () => openModelConfigModal());
document.querySelector("#closeModelConfigModalBtn").addEventListener("click", () => closeModelConfigModal());
document.querySelector("#cancelModelConfigBtn").addEventListener("click", () => closeModelConfigModal());
document.querySelector("#fetchModelListBtn").addEventListener("click", () => fetchModelList());
document.querySelector("#addModelRowBtn").addEventListener("click", () => addModelRow());
document.querySelector("#testModelConfigBtn").addEventListener("click", () => testModelConfig());
modelConfigForm.elements.configProvider.addEventListener("change", () => updateModelProviderHelp());
modelConfigModal.addEventListener("click", (event) => {
  if (event.target === modelConfigModal) closeModelConfigModal();
});
addPersonaBtn.addEventListener("click", () => openPersonaModal());
closePersonaModalBtn.addEventListener("click", () => closePersonaModal());
personaModal.addEventListener("click", (event) => {
  if (event.target === personaModal) closePersonaModal();
});
closeTextEditorModalBtn.addEventListener("click", () => closeTextEditorModal());
textEditorModal.addEventListener("click", (event) => {
  if (event.target === textEditorModal) closeTextEditorModal();
});
document.querySelector("#closeAuditDetailModalBtn")?.addEventListener("click", () => closeAuditDetailModal());
document.querySelector("#auditDetailModal")?.addEventListener("click", (event) => {
  if (event.target === document.querySelector("#auditDetailModal")) closeAuditDetailModal();
});
document.querySelector("#rollbackAuditBtn")?.addEventListener("click", () => {
  if (activeAuditForModal) confirmRollbackAudit(activeAuditForModal);
});
textEditorTextarea.addEventListener("input", () => syncExpandedTextarea());
textEditorTextarea.addEventListener("keydown", (event) => event.stopPropagation());
personaModal.addEventListener("keydown", stopEditableModalKeyPropagation);
agentPersonaModal.addEventListener("keydown", stopEditableModalKeyPropagation);
personaAgentSelect.addEventListener("change", () => selectPersonaAgent(personaAgentSelect.value));
personaForm.addEventListener("submit", (event) => submitPersona(event));
importCardIntoPersonaBtn.addEventListener("click", () => importCharacterCardIntoPersona());
translatePersonaBtn.addEventListener("click", () => translatePersonaFiles());
cardFileInput.addEventListener("change", () => updateCardFileName());
personaForm.elements.translateTargetLanguage.addEventListener("input", () => updateTranslationEstimate());
for (const name of ["translateChunkChars", "translateTimeoutSeconds", "translateMaxTokens", "translateRetryOnLength"]) {
  personaForm.elements[name].addEventListener("input", () => {
    savePersonaTranslateSettings();
    updateTranslationEstimate();
  });
  personaForm.elements[name].addEventListener("change", () => {
    savePersonaTranslateSettings();
    updateTranslationEstimate();
  });
}
personaForm.elements.translateLanguagePreset.addEventListener("change", () => {
  const value = personaForm.elements.translateLanguagePreset.value;
  if (value) {
    personaForm.elements.translateTargetLanguage.value = value;
    updateTranslationEstimate();
  }
});
personaForm.elements.soul.addEventListener("input", () => updateTranslationEstimate());
personaSearchInput.addEventListener("input", () => {
  state.personaSearch = personaSearchInput.value.trim();
  renderPersonas();
});
personaAiEnabled.addEventListener("change", () => updatePersonaAiUi());
personaAiProvider.addEventListener("change", () => updatePersonaAiUi());
personaAiModelConfig.addEventListener("change", () => updatePersonaAiUi());
personaAiModel.addEventListener("change", () => {
  state.personaAiModel = personaAiModel.value;
});
editAgentPersonaBtn.addEventListener("click", () => openAgentPersonaModal());
closeAgentPersonaModalBtn.addEventListener("click", () => closeAgentPersonaModal());
agentPersonaModal.addEventListener("click", (event) => {
  if (event.target === agentPersonaModal) closeAgentPersonaModal();
});
agentPersonaForm.addEventListener("submit", (event) => submitAgentPersona(event));
appendAgentsPriorityPromptBtn.addEventListener("click", () => {
  const marker = "## 人设优先级与工具边界";
  toggleAgentPersonaPrompt("agents", promptTemplateWithMarker(agentsPriorityTemplate.value, defaultAgentsPriorityPrompt, marker), marker, "AGENTS.md");
});
appendUserPriorityPromptBtn.addEventListener("click", () => {
  const marker = "## 人设与用户偏好优先级";
  toggleAgentPersonaPrompt("user", promptTemplateWithMarker(userPriorityTemplate.value, defaultUserPriorityPrompt, marker), marker, "USER.md");
});
agentsPriorityTemplate.addEventListener("input", () => savePersonaPromptTemplates());
userPriorityTemplate.addEventListener("input", () => savePersonaPromptTemplates());
resetPriorityTemplatesBtn.addEventListener("click", () => resetPersonaPromptTemplates());
agentPersonaForm.elements.agents.addEventListener("input", () => updateAgentPersonaPromptButtons());
agentPersonaForm.elements.user.addEventListener("input", () => updateAgentPersonaPromptButtons());
loginForm.addEventListener("submit", (event) => submitLogin(event));
auditSearchInput?.addEventListener("input", () => {
  state.auditFilters.query = auditSearchInput.value.trim();
  state.auditFilters.page = 1;
  renderAudit();
});
auditActionFilter?.addEventListener("change", () => {
  state.auditFilters.action = auditActionFilter.value;
  state.auditFilters.page = 1;
  renderAudit();
});
auditResultFilter?.addEventListener("change", () => {
  state.auditFilters.result = auditResultFilter.value;
  state.auditFilters.page = 1;
  renderAudit();
});
navItems.forEach((button) => {
  button.addEventListener("click", () => {
    if (button.dataset.viewTarget === "task-form") clearForm();
    else setActiveView(button.dataset.viewTarget);
  });
});
taskTabs.forEach((button) => {
  button.addEventListener("click", () => setActiveTaskTab(button.dataset.taskTab));
});

disableBrowserAutocomplete();
clearLegacyLocalModelApiKeys();
loadPersonaPromptTemplates();
enhanceTextareas();
initTheme();
initSidebar();
initStudio({ state, api, showStatus, setActiveView, escapeHtml, errorMessage });
new MutationObserver((mutations) => {
  for (const mutation of mutations) {
    mutation.addedNodes.forEach((node) => {
      if (node instanceof Element) enhanceTextareas(node);
    });
  }
}).observe(document.body, { childList: true, subtree: true });
await boot();

function initTheme() {
  const savedTheme = localStorage.getItem("watchtower_theme");
  const systemPrefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  const currentTheme = savedTheme || (systemPrefersDark ? "dark" : "light");
  applyTheme(currentTheme);

  document.querySelector("#themeToggleBtn")?.addEventListener("click", () => {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    const nextTheme = isDark ? "light" : "dark";
    applyTheme(nextTheme);
  });
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  localStorage.setItem("watchtower_theme", theme);
  const themeIcon = document.querySelector("#themeIcon use");
  if (themeIcon) {
    themeIcon.setAttribute("href", theme === "dark" ? "#icon-sun" : "#icon-moon");
  }
}

function initSidebar() {
  const appFrame = document.querySelector("#appFrame");
  const sidebarBtn = document.querySelector("#sidebarToggleBtn");
  if (!sidebarBtn || !appFrame) return;

  const toggle = () => {
    appFrame.classList.toggle("sidebarCollapsed");
    localStorage.setItem("watchtower_sidebar_collapsed", appFrame.classList.contains("sidebarCollapsed") ? "true" : "false");
  };

  sidebarBtn.addEventListener("click", toggle);

  if (localStorage.getItem("watchtower_sidebar_collapsed") === "true") {
    appFrame.classList.add("sidebarCollapsed");
  }

  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
      e.preventDefault();
      toggle();
    }
  });
}

const viewBreadcrumbs = {
  overview: { category: "监控中枢", title: "监控任务" },
  "task-form": { category: "监控中枢", title: "新建/编辑监控" },
  "task-workspace": { category: "监控中枢", title: "任务详情与诊断" },
  "notes-studio": { category: "知识工作台", title: "沉浸视听笔记" },
  "notes-library": { category: "知识工作台", title: "知识资产库" },
  unprompted: { category: "知识工作台", title: "即兴表达训练" },
  "ai-review": { category: "智能与人设", title: "AI 审核" },
  "model-config": { category: "智能与人设", title: "模型配置" },
  persona: { category: "智能与人设", title: "角色管理" },
  audit: { category: "系统管理", title: "审计日志" },
};

function updateBreadcrumbs(view) {
  const meta = viewBreadcrumbs[view] || { category: "Watchtower", title: "控制台" };
  const catEl = document.querySelector("#breadcrumbCategory");
  const titleEl = document.querySelector("#breadcrumbTitle");
  if (catEl) catEl.textContent = meta.category;
  if (titleEl) titleEl.textContent = meta.title;
}

async function boot() {
  try {
    const auth = await api("/api/auth/status", { skipAuthRedirect: true });
    state.authRequired = auth.required === true;
    state.authenticated = auth.authenticated === true;
    state.csrfToken = auth.csrfToken || "";
    renderAuth();
    if (state.authRequired && !state.authenticated) {
      showStatus("控制台已启用访问令牌，请先登录。", "info");
      return;
    }
    await loadConfig();
    await loadHealth();
    await loadSources();
    await loadModelConfigs();
    await loadPersonas();
    await loadAiReviewTasks();
    await loadNotes();
    await refresh();
  } catch (error) {
    showStatus(errorMessage(error), "error");
  }
}

async function submitLogin(event) {
  event.preventDefault();
  loginStatus.textContent = "登录中";
  try {
    const form = new FormData(loginForm);
    const result = await api("/api/auth/login", {
      method: "POST",
      body: { token: String(form.get("token") || "") },
      skipAuthRedirect: true,
    });
    state.authRequired = result.required === true;
    state.authenticated = result.authenticated === true;
    state.csrfToken = result.csrfToken || "";
    renderAuth();
    loginStatus.textContent = "已登录";
    await loadConfig();
    await loadHealth();
    await loadSources();
    await loadModelConfigs();
    await loadPersonas();
    await loadAiReviewTasks();
    await loadNotes();
    await refresh();
  } catch (error) {
    loginStatus.textContent = errorMessage(error);
    showStatus(`登录失败：${errorMessage(error)}`, "error");
  }
}

function renderAuth() {
  const needsLogin = state.authRequired && !state.authenticated;
  loginPanel.hidden = !needsLogin;
  appContent.hidden = needsLogin;
  configBanner.hidden = needsLogin || !state.config;
}

async function loadConfig() {
  const data = await api("/api/config");
  state.config = data.config;
  renderConfig();
}

async function loadHealth() {
  const data = await api("/api/health");
  state.health = data;
  renderConfig();
}

function renderConfig() {
  if (!state.config) {
    configBanner.hidden = true;
    configBanner.innerHTML = "";
    return;
  }
  configBanner.hidden = false;

  const totalTasks = state.tasks?.length ?? 0;
  const runningTasks = state.tasks?.filter((t) => t.enabled).length ?? 0;
  const outboxCount = state.tasks?.reduce((sum, t) => sum + (t.status?.pendingOutboxCount || 0), 0) ?? 0;
  const lastCheckTime = formatWorkerLastCheck(state.health?.worker);

  configBanner.innerHTML = `
    <div class="cleanBannerStrip">
      <div class="bannerItem">
        <span class="label">任务概况:</span>
        <strong class="val">共 ${totalTasks} 个任务，${runningTasks} 个运行中</strong>
      </div>
      <div class="bannerDivider"></div>
      <div class="bannerItem">
        <span class="label">待发送提醒:</span>
        <strong class="val">${outboxCount} 条</strong>
      </div>
      <div class="bannerDivider"></div>
      <div class="bannerItem">
        <span class="label">上次检查:</span>
        <strong class="val">${escapeHtml(lastCheckTime)}</strong>
      </div>
    </div>
  `;

  if (statusBanner && !statusBanner.classList.contains("error")) {
    statusBanner.hidden = true;
  }
}

function setActiveView(view) {
  state.activeView = view || "overview";
  viewPanels.forEach((panel) => {
    panel.classList.toggle("active", panel.dataset.view === state.activeView);
  });

  const isEditingTask = state.activeView === "task-form" && Boolean(state.editingTaskId);
  const activeNavTarget = isEditingTask ? "overview" : state.activeView;
  navItems.forEach((button) => {
    button.classList.toggle("active", button.dataset.viewTarget === activeNavTarget);
  });

  updateBreadcrumbs(state.activeView);

  if (state.activeView === "notes-library") {
    loadNotes({ quiet: true });
  }

  if (state.activeView === "task-workspace" && !selectedTask()) {
    showStatus("请先在“监控任务”里选择一个任务。", "info");
    setActiveView("overview");
  }
}

function setActiveTaskTab(tab) {
  state.activeTaskTab = tab || "detail";
  taskTabs.forEach((button) => {
    button.classList.toggle("active", button.dataset.taskTab === state.activeTaskTab);
  });
  taskTabPanels.forEach((panel) => {
    panel.classList.toggle("active", panel.dataset.taskTabPanel === state.activeTaskTab);
  });
}

async function openSelectedTaskWorkspace(tab = "detail") {
  if (!selectedTask()) {
    showStatus("请先在“监控任务”里选择一个任务。", "info");
    setActiveView("overview");
    return;
  }
  setActiveTaskTab(tab);
  setActiveView("task-workspace");
}

function updateNavSummary() {
  const tasks = Array.isArray(state.tasks) ? state.tasks : [];
  const auditEntries = Array.isArray(state.auditEntries) ? state.auditEntries : [];
  const personas = Array.isArray(state.personas) ? state.personas : [];
  const modelConfigs = Array.isArray(state.modelConfigs) ? state.modelConfigs : [];
  const aiReviewTasks = Array.isArray(state.aiReviewTasks) ? state.aiReviewTasks : [];

  if (navOverviewCount) navOverviewCount.textContent = String(tasks.length);
  if (navAuditCount) navAuditCount.textContent = String(auditEntries.length);
  if (navPersonaCount) navPersonaCount.textContent = String(personas.length);
  if (navModelConfigCount) navModelConfigCount.textContent = String(modelConfigs.length);

  const pendingReview = tasks.reduce((sum, task) => sum + (task.status?.reviewPendingCount || 0), 0);
  if (navAiReviewCount) navAiReviewCount.textContent = String(pendingReview || aiReviewTasks.length);
  if (taskTabOutboxCount) taskTabOutboxCount.textContent = String(selectedTask()?.status?.pendingOutboxCount || 0);
}

function formatWorkerLastCheck(worker) {
  if (!worker?.lastCheck?.checkedAt) return "暂无";
  const time = formatTime(worker.lastCheck.checkedAt);
  const errors = worker.lastCheck.errorCount > 0 ? `，异常 ${worker.lastCheck.errorCount}` : "";
  const reviewed = worker.lastCheck.reviewedCount > 0 ? `，AI审 ${worker.lastCheck.reviewedCount}` : "";
  const deferred = worker.lastCheck.reviewDeferredCount > 0 ? `，留后 ${worker.lastCheck.reviewDeferredCount}` : "";
  const reviewFailures = worker.lastCheck.reviewFailureCount > 0 ? `，审核异常 ${worker.lastCheck.reviewFailureCount}` : "";
  const delivered = worker.lastCheck.reviewDeliveredCount > 0 ? `，已发 ${worker.lastCheck.reviewDeliveredCount}` : "";
  const deliveryFailures = worker.lastCheck.reviewDeliveryFailureCount > 0 ? `，发送异常 ${worker.lastCheck.reviewDeliveryFailureCount}` : "";
  return `${time}，到期 ${worker.lastCheck.dueTaskCount}${reviewed}${deferred}${reviewFailures}${delivered}${deliveryFailures}${errors}`;
}

async function loadSources() {
  const data = await api("/api/sources");
  const supported = new Set(data.sources);
  const catalogSources = Object.keys(sourceCatalog).filter((source) => supported.has(source));
  const visibleSources = catalogSources.length ? catalogSources : data.sources.filter((source) => source.startsWith("agent-reach:"));
  const previousSource = sourceSelect.value;

  sourceSelect.replaceChildren(...visibleSources.map((source) => {
    const option = document.createElement("option");
    option.value = source;
    option.textContent = sourceLabel(source);
    return option;
  }));
  if (previousSource && visibleSources.includes(previousSource)) {
    sourceSelect.value = previousSource;
  } else if (state.editingTaskId) {
    const editingTask = state.tasks.find((task) => task.id === state.editingTaskId);
    if (editingTask?.source?.type && visibleSources.includes(editingTask.source.type)) {
      sourceSelect.value = editingTask.source.type;
    }
  }
  updateTargetTypeOptions();
  if (!state.editingTaskId) resetMonitorDraftsForSource();
  updateNotificationUi();
  updateNotificationTemplateUi();
  updateNotificationBatchUi();
}

async function refresh(options = {}) {
  const action = async () => {
    await loadHealth();
    const data = await api("/api/tasks");
    state.tasks = data.tasks;
    renderConfig();
    await loadModelConfigs({ quiet: true });
    await loadAiReviewTasks({ quiet: true });
    await loadAudit({ quiet: true });
    await loadNotes({ quiet: true });
    renderTasks();
    renderAiReviewPanel();
    if (state.selectedTaskId && state.tasks.some((task) => task.id === state.selectedTaskId)) {
      renderTaskDetail(selectedTask());
      await loadOutbox(state.selectedTaskId, { quiet: true });
      await loadRuns(state.selectedTaskId, { quiet: true });
      await loadNotificationHistory(state.selectedTaskId, { quiet: true });
    } else {
      state.selectedTaskId = null;
      state.loadedOutbox = [];
      state.loadedRuns = [];
      state.loadedNotificationHistory = [];
      state.notificationPreview = null;
      renderTaskDetail(null);
      renderOutbox([]);
      renderRuns([]);
      renderNotificationHistory([]);
      renderNotificationPreview(null);
    }
    if (lastUpdated) lastUpdated.textContent = `刷新于 ${formatTime(new Date())}`;
    showStatus("本机服务在线；任务设为“微信提醒我”后，新命中内容会按当前策略提醒。", "ok");
  };

  if (options.noLock) {
    try {
      await action();
    } catch (error) {
      showStatus(`刷新失败：${errorMessage(error)}`, "error");
    }
    return;
  }

  await withUiLock(action, "刷新失败");
}

async function loadAudit(options = {}) {
  try {
    const data = await api("/api/audit?limit=200");
    state.auditEntries = data.entries || [];
    state.auditFilters.page = 1;
    renderAudit();
  } catch (error) {
    state.auditEntries = [];
    renderAudit();
    if (!options.quiet) showStatus(`读取最近操作失败：${errorMessage(error)}`, "error");
  }
}

async function withUiLock(action, failurePrefix, onFailure) {
  setButtonsDisabled(true);
  try {
    await action();
  } catch (error) {
    const message = errorMessage(error);
    if (onFailure) onFailure(message);
    showStatus(`${failurePrefix}：${message}`, "error");
  } finally {
    setButtonsDisabled(false);
    updateNotificationButtons();
  }
}

async function submitTask(event) {
  event.preventDefault();
  const isEditing = Boolean(state.editingTaskId);
  await withUiLock(async () => {
    if (formStatus) formStatus.textContent = "保存中";
    const form = new FormData(taskForm);
    const intervalMinutes = Number(form.get("intervalMinutes") || 5);
    const aiReviewIntervalMinutes = Number(form.get("aiReviewIntervalMinutes") || 5);
    const aiReviewMaxItemsPerRun = Number(form.get("aiReviewMaxItemsPerRun") || 0);
    const aiReviewMaxItemsPerDay = Number(form.get("aiReviewMaxItemsPerDay") || 0);
    const aiReviewMaxItemsPerMonth = Number(form.get("aiReviewMaxItemsPerMonth") || 0);
    const maxNotificationsPerHour = Number(form.get("maxNotificationsPerHour") || 0);
    const notificationRetryDelayMinutes = Number(form.get("notificationRetryDelayMinutes") || 0);
    const notificationMaxAttempts = Number(form.get("notificationMaxAttempts") || 0);
    const notificationBatchWindowMinutes = Number(form.get("notificationBatchWindowMinutes") || 0);
    const editingTask = isEditing ? state.tasks.find((task) => task.id === state.editingTaskId) : null;
    const sourceType = String(form.get("sourceType") || editingTask?.source?.type || "");
    if (!sourceType) throw new Error("任务来源为空，请重新选择平台后再保存");
    const monitors = collectMonitorDrafts(sourceType);
    const payload = {
      name: textValue(form.get("name")) ?? (state.editingTaskId ? undefined : `${sourceLabel(sourceType)} 监控`),
      profile: String(form.get("profile") || "production"),
      monitors,
      keywords: [],
      intervalMs: Math.max(1, intervalMinutes) * 60_000,
      aiStrategy: String(form.get("aiStrategy") || "rules_only"),
      aiReviewEnabled: form.get("aiReviewEnabled") === "on",
      aiReviewInstructions: textValue(form.get("aiReviewInstructions")),
      aiReviewIntervalMs: Math.max(1, aiReviewIntervalMinutes) * 60_000,
      aiReviewMaxItemsPerRun: Math.max(0, aiReviewMaxItemsPerRun),
      aiReviewMaxItemsPerDay: Math.max(0, aiReviewMaxItemsPerDay),
      aiReviewMaxItemsPerMonth: Math.max(0, aiReviewMaxItemsPerMonth),
      aiReviewMode: String(form.get("aiReviewMode") || "balanced"),
      aiReviewOnError: String(form.get("aiReviewOnError") || "hold"),
      enabled: form.get("enabled") === "on",
      notificationChannel: String(form.get("notificationChannel") || "noop"),
      notificationTarget: textValue(form.get("notificationTarget")),
      notificationDeliveryMode: String(form.get("notificationDeliveryMode") || "single"),
      notificationTemplate: notificationTemplateForSubmit(String(form.get("notificationDeliveryMode") || "single")),
      notificationBatchMode: String(form.get("notificationBatchMode") || "immediate"),
      notificationBatchCount: Math.max(1, Number(form.get("notificationBatchCount") || 3)),
      notificationBatchWindowMs: Math.max(1, notificationBatchWindowMinutes) * 60_000,
      quietHoursEnabled: form.get("quietHoursEnabled") === "on",
      quietHoursStart: String(form.get("quietHoursStart") || "22:00"),
      quietHoursEnd: String(form.get("quietHoursEnd") || "08:00"),
      maxNotificationsPerHour: Math.max(0, maxNotificationsPerHour),
      notificationRetryDelayMs: Math.max(0, notificationRetryDelayMinutes) * 60_000,
      notificationMaxAttempts: Math.max(0, notificationMaxAttempts),
    };
    if (state.editingTaskId) {
      await api(`/api/tasks/${encodeURIComponent(state.editingTaskId)}`, { method: "PATCH", body: payload });
    } else {
      payload.sourceType = sourceType;
      payload.target = monitors[0]?.target || buildTarget(sourceType, String(form.get("targetType") || ""), String(form.get("target") || ""));
      await api("/api/tasks", { method: "POST", body: payload });
    }
    state.editingTaskId = null;
    await refresh();
    setActiveView("overview");
    showStatus(isEditing ? "任务编辑已保存" : "监控任务已创建", "ok");
  }, "保存失败");
}

async function runAiReview() {
  await withUiLock(async () => {
    const data = await api("/api/review/run", { method: "POST", body: {} });
    await refresh();
    const result = data.result;
    const sentText = result.delivered > 0 ? `，已发微信 ${result.delivered} 条` : "";
    const deferredText = result.deferred > 0 ? `，留到下轮 ${result.deferred} 条` : "";
    const failedText = result.failures > 0 || result.deliveryFailures > 0
      ? `，审核/发送异常 ${result.failures + result.deliveryFailures} 条`
      : "";
    showStatus(`AI 审核完成：审核 ${result.reviewed} 条，通过 ${result.approved} 条，拒绝 ${result.rejected} 条${deferredText}${sentText}${failedText}。`, failedText ? "error" : "ok");
  }, "AI 审核失败");
}

async function loadModelConfigs(options = {}) {
  try {
    const data = await api("/api/ai-model-configs");
    state.modelConfigs = data.modelConfigs || [];
    renderModelConfigList();
    updateAiReviewModelUi();
    updatePersonaAiUi();
    updateNavSummary();
  } catch (error) {
    state.modelConfigs = [];
    renderModelConfigList();
    updateAiReviewModelUi();
    updatePersonaAiUi();
    if (!options.quiet) showStatus(`读取模型配置失败：${errorMessage(error)}`, "error");
  }
}

async function submitModelConfig(event) {
  event.preventDefault();
  await withUiLock(async () => {
    const form = new FormData(modelConfigForm);
    const models = selectedModelNames();
    const apiKeyInput = textValue(form.get("configApiKeyEnv"));
    const payload = {
      id: textValue(form.get("configId")),
      name: textValue(form.get("configName")) || "模型配置",
      provider: String(form.get("configProvider") || "openai_compatible"),
      baseUrl: textValue(form.get("configBaseUrl")),
      apiKeyEnv: saveableApiKeyEnv(apiKeyInput),
      models,
    };
    const result = await api("/api/ai-model-configs", { method: "POST", body: payload });
    rememberLocalModelApiKey(result.modelConfig.id, apiKeyInput);
    modelConfigStatus.textContent = result.created ? "已创建模型配置" : "已保存模型配置";
    await loadModelConfigs();
    closeModelConfigModal();
  }, "保存模型配置失败");
}

async function deleteModelConfig(configId) {
  if (!confirm("确定删除这个模型配置吗？正在被 AI 审核任务使用的配置不会被删除。")) return;
  await withUiLock(async () => {
    await api(`/api/ai-model-configs/${encodeURIComponent(configId)}/delete`, { method: "POST", body: { confirmDelete: true } });
    forgetLocalModelApiKey(configId);
    if (modelConfigForm.elements.configId.value === configId) closeModelConfigModal();
    await loadModelConfigs();
    showStatus("模型配置已删除", "ok");
  }, "删除模型配置失败");
}

function openModelConfigModal(config = null) {
  clearModelConfigForm();
  if (config) fillModelConfigForm(config);
  else {
    modelConfigDialogTitle.textContent = "添加 API 配置";
    updateModelProviderHelp();
    renderModelRows();
  }
  modelConfigModal.hidden = false;
  modelConfigForm.elements.configName.focus();
}

function closeModelConfigModal() {
  modelConfigModal.hidden = true;
  modelConfigStatus.textContent = "";
}

function clearModelConfigForm() {
  modelConfigForm.reset();
  modelConfigForm.elements.configId.value = "";
  modelConfigForm.elements.configProvider.value = "deepseek";
  modelConfigStatus.textContent = "";
  modelConfigTestStatus.textContent = "尚未测试。";
  modelConfigTestStatus.className = "modelTestStatus";
  state.fetchedModelNames = [];
  state.modelRows = [""];
  updateModelProviderHelp();
  renderModelRows();
}

function fillModelConfigForm(config) {
  modelConfigDialogTitle.textContent = "编辑 API 配置";
  modelConfigForm.elements.configId.value = config.id;
  modelConfigForm.elements.configName.value = config.name || "";
  modelConfigForm.elements.configProvider.value = config.provider || "openai_compatible";
  modelConfigForm.elements.configBaseUrl.value = config.baseUrl || "";
  modelConfigForm.elements.configApiKeyEnv.value = config.apiKeyEnv || localModelApiKey(config.id) || "";
  state.fetchedModelNames = [...(config.models || [])];
  state.modelRows = config.models?.length ? [...config.models] : [""];
  modelConfigStatus.textContent = `正在编辑：${config.id}`;
  modelConfigTestStatus.textContent = "尚未测试。";
  modelConfigTestStatus.className = "modelTestStatus";
  updateModelProviderHelp();
  renderModelRows();
}

async function fetchModelList() {
  const button = document.querySelector("#fetchModelListBtn");
  button.disabled = true;
  try {
    const payload = currentModelConfigPayload();
    const requestUrl = previewModelListUrl(payload.provider, payload.baseUrl);
    modelConfigStatus.textContent = `正在拉取模型列表，最多等待 9 秒... 请求：${requestUrl}`;
    const result = await api("/api/ai-model-configs/fetch-models", {
      method: "POST",
      body: payload,
      timeoutMs: 9_000,
      timeoutLabel: "拉取模型列表",
    });
    rememberLocalModelApiKey(textValue(new FormData(modelConfigForm).get("configId")), textValue(new FormData(modelConfigForm).get("configApiKeyEnv")));
    const existing = selectedModelNames();
    state.fetchedModelNames = [...new Set([...(result.models || []), ...state.fetchedModelNames])];
    if (existing.length === 0 && result.models?.length) state.modelRows = [result.models[0]];
    renderModelRows();
    const durationMs = result.durationMs ?? 0;
    modelConfigStatus.textContent = `已拉取 ${result.count || 0} 个模型，用时 ${formatDuration(durationMs)}；请求：${result.requestUrl || result.baseUrl}`;
  } catch (error) {
    modelConfigStatus.textContent = `拉取模型失败：${errorMessage(error)}`;
    showStatus(`拉取模型失败：${errorMessage(error)}`, "error");
  } finally {
    button.disabled = false;
  }
}

async function testModelConfig() {
  const models = selectedModelNames();
  if (!models.length) {
    modelConfigTestStatus.textContent = "请先至少填写或选择 1 个模型。";
    modelConfigTestStatus.className = "modelTestStatus error";
    return;
  }
  const button = document.querySelector("#testModelConfigBtn");
  button.disabled = true;
  try {
    modelConfigTestStatus.textContent = `正在测试 ${models.length} 个模型...`;
    modelConfigTestStatus.className = "modelTestStatus";
    const commonPayload = currentModelConfigPayload();
    const results = [];
    for (const model of models) {
      try {
        const result = await api("/api/ai-model-configs/test-model", {
          method: "POST",
          body: { ...commonPayload, model },
          timeoutMs: 13_000,
          timeoutLabel: `测试模型 ${model}`,
        });
        results.push({ model, ok: true, text: `通过，用时 ${formatDuration(result.durationMs || 0)}${result.sampleText ? `，返回：${result.sampleText}` : ""}` });
      } catch (error) {
        results.push({ model, ok: false, text: errorMessage(error) });
      }
    }
    const failures = results.filter((result) => !result.ok).length;
    rememberLocalModelApiKey(textValue(new FormData(modelConfigForm).get("configId")), textValue(new FormData(modelConfigForm).get("configApiKeyEnv")));
    modelConfigTestStatus.className = `modelTestStatus ${failures ? "error" : "ok"}`;
    modelConfigTestStatus.innerHTML = results.map((result) => `
      <div class="${result.ok ? "ok" : "error"}">
        <strong>${escapeHtml(result.model)}</strong>
        <span>${escapeHtml(result.text)}</span>
      </div>
    `).join("");
  } catch (error) {
    modelConfigTestStatus.textContent = `测试模型失败：${errorMessage(error)}`;
    modelConfigTestStatus.className = "modelTestStatus error";
  } finally {
    button.disabled = false;
  }
}

function currentModelConfigPayload() {
  const form = new FormData(modelConfigForm);
  const configId = textValue(form.get("configId"));
  const apiKeyInput = textValue(form.get("configApiKeyEnv")) || (configId ? localModelApiKey(configId) : undefined);
  return {
    provider: String(form.get("configProvider") || "openai_compatible"),
    baseUrl: textValue(form.get("configBaseUrl")),
    ...apiKeyPayload(apiKeyInput),
  };
}

function previewModelListUrl(provider, baseUrl) {
  const trimmedBaseUrl = (baseUrl || defaultModelBaseUrl(provider) || "").replace(/\/$/, "");
  if (!trimmedBaseUrl) return "请填写 Base URL";
  return provider === "ollama" ? `${trimmedBaseUrl}/api/tags` : `${trimmedBaseUrl}/models`;
}

function defaultModelBaseUrl(provider) {
  const defaults = {
    openai: "https://api.openai.com/v1",
    deepseek: "https://api.deepseek.com/v1",
    ollama: "http://127.0.0.1:11434",
    lm_studio: "http://127.0.0.1:1234/v1",
    moonshot: "https://api.moonshot.cn/v1",
    zai: "https://open.bigmodel.cn/api/paas/v4",
    cerebras: "https://api.cerebras.ai/v1",
  };
  return defaults[provider] || "";
}

function selectedModelNames() {
  syncModelRowsFromDom();
  return [...new Set(state.modelRows.map((model) => model.trim()).filter(Boolean))];
}

function apiKeyPayload(value) {
  if (!value) return {};
  return looksLikeRawApiKey(value) ? { apiKey: value } : { apiKeyEnv: value };
}

function saveableApiKeyEnv(value) {
  if (!value || looksLikeRawApiKey(value)) return undefined;
  return value;
}

function looksLikeRawApiKey(value) {
  return /^(sk-|ak-|eyJ|[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{12,})/.test(value.trim());
}

function localModelApiKey(configId) {
  if (!configId) return "";
  return state.modelApiKeys[configId] || "";
}

function rememberLocalModelApiKey(configId, value) {
  if (!configId) return;
  if (!value) {
    forgetLocalModelApiKey(configId);
    return;
  }
  if (looksLikeRawApiKey(value)) state.modelApiKeys[configId] = value;
  else forgetLocalModelApiKey(configId);
}

function forgetLocalModelApiKey(configId) {
  if (!configId) return;
  delete state.modelApiKeys[configId];
  removeLegacyLocalModelApiKey(configId);
}

function clearLegacyLocalModelApiKeys() {
  try {
    const keys = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key?.startsWith(localModelApiKeyPrefix)) keys.push(key);
    }
    keys.forEach((key) => window.localStorage.removeItem(key));
  } catch {
    // Browser storage can be unavailable; temporary API keys stay in memory only.
  }
}

function removeLegacyLocalModelApiKey(configId) {
  try {
    window.localStorage.removeItem(`${localModelApiKeyPrefix}${configId}`);
  } catch {
    // Nothing to clean up when browser storage is unavailable.
  }
}

function formatDuration(durationMs) {
  if (!Number.isFinite(durationMs)) return "未知";
  if (durationMs < 1000) return `${Math.max(0, Math.round(durationMs))}ms`;
  return `${(durationMs / 1000).toFixed(1)}s`;
}

function addModelRow(value = "") {
  syncModelRowsFromDom();
  state.modelRows.push(value);
  renderModelRows();
}

function syncModelRowsFromDom() {
  if (!modelRowList) return;
  const fields = [...modelRowList.querySelectorAll('[data-field="modelName"]')];
  if (fields.length) state.modelRows = fields.map((field) => field.value);
}

function renderModelRows() {
  if (!modelRowList) return;
  const rows = state.modelRows.length ? state.modelRows : [""];
  const fetchedNames = [...new Set(state.fetchedModelNames)];
  modelFetchSummary.textContent = fetchedNames.length
    ? `已拉取 ${fetchedNames.length} 个模型，当前启用 ${rows.filter((model) => model.trim()).length} 个。`
    : `尚未拉取模型，当前启用 ${rows.filter((model) => model.trim()).length} 个。`;
  modelRowList.replaceChildren(...rows.map((value, index) => {
    const row = document.createElement("div");
    row.className = "modelRow";
    const selectOptions = [
      '<option value="">从拉取结果选择</option>',
      ...fetchedNames.map((model) => `<option value="${escapeAttribute(model)}" ${model === value ? "selected" : ""}>${escapeHtml(model)}</option>`),
    ].join("");
    row.innerHTML = `
      <span class="modelRowIndex">模型 ${index + 1}</span>
      <input data-field="modelName" autocomplete="off" value="${escapeAttribute(value)}" placeholder="例如 deepseek-chat" />
      <select data-field="modelSelect" ${fetchedNames.length ? "" : "disabled"}>${selectOptions}</select>
      <button type="button" class="secondary" data-action="remove" ${rows.length <= 1 ? "disabled" : ""}>删除</button>
    `;
    const input = row.querySelector('[data-field="modelName"]');
    const select = row.querySelector('[data-field="modelSelect"]');
    input.addEventListener("input", (event) => {
      state.modelRows[index] = event.target.value;
      modelFetchSummary.textContent = fetchedNames.length
        ? `已拉取 ${fetchedNames.length} 个模型，当前启用 ${selectedModelNames().length} 个。`
        : `尚未拉取模型，当前启用 ${selectedModelNames().length} 个。`;
    });
    select.addEventListener("change", (event) => {
      if (!event.target.value) return;
      input.value = event.target.value;
      state.modelRows[index] = event.target.value;
      modelFetchSummary.textContent = `已拉取 ${fetchedNames.length} 个模型，当前启用 ${selectedModelNames().length} 个。`;
    });
    row.querySelector('[data-action="remove"]').addEventListener("click", () => {
      state.modelRows.splice(index, 1);
      renderModelRows();
    });
    return row;
  }));
}

function updateModelProviderHelp() {
  const provider = modelConfigForm.elements.configProvider.value;
  const help = {
    deepseek: "默认地址：https://api.deepseek.com/v1；可留空使用默认地址。",
    openai: "默认地址：https://api.openai.com/v1；需要可用的 OpenAI API Key。",
    ollama: "默认地址：http://127.0.0.1:11434；本机 Ollama 不需要 API Key。",
    lm_studio: "默认地址：http://127.0.0.1:1234/v1；请确认 LM Studio 已开启本地服务。",
    moonshot: "默认地址：https://api.moonshot.cn/v1；可留空使用默认地址。",
    zai: "默认地址：https://open.bigmodel.cn/api/paas/v4；可留空使用默认地址。",
    volcengine: "火山方舟请填写控制台给出的 OpenAI 兼容 Base URL。",
    cerebras: "默认地址：https://api.cerebras.ai/v1；可留空使用默认地址。",
    openai_compatible: "适合中转站或兼容接口；通常需要填写 Base URL。",
    custom: "自定义接口必须填写 Base URL，并确认它支持 OpenAI-compatible /models。",
  };
  modelProviderHelp.textContent = help[provider] || "";
}

function renderModelConfigList() {
  if (!modelConfigList) return;
  const totalModels = state.modelConfigs.reduce((sum, config) => sum + (config.models?.length || 0), 0);
  modelConfigTitle.textContent = `${state.modelConfigs.length} 套 API 配置，${totalModels} 个启用模型`;
  modelConfigSummary.innerHTML = `
    <div><span>API 配置</span><strong>${state.modelConfigs.length}</strong></div>
    <div><span>启用模型</span><strong>${totalModels}</strong></div>
    <div><span>默认用途</span><strong>AI 审核</strong></div>
  `;
  if (!state.modelConfigs.length) {
    modelConfigList.innerHTML = '<div class="empty">还没有 API 配置。点击“添加 API 配置”，填写服务商和 Key 后可以拉取模型。</div>';
    return;
  }
  modelConfigList.replaceChildren(...state.modelConfigs.map((config) => {
    const node = document.createElement("article");
    node.className = "modelConfigCard";
    const models = config.models || [];
    const visibleModels = models.slice(0, 4);
    const hiddenModelCount = Math.max(0, models.length - visibleModels.length);
    const modelPills = models.length
      ? `${visibleModels.map((model) => `<span>${escapeHtml(model)}</span>`).join("")}${hiddenModelCount ? `<span>+${hiddenModelCount}</span>` : ""}`
      : '<span>暂无启用模型</span>';
    node.innerHTML = `
      <div class="modelConfigMain">
        <div class="taskTitle">
          <strong>${escapeHtml(config.name)}</strong>
        </div>
        <div class="modelPills">${modelPills}</div>
      </div>
      <div class="modelConfigActions">
        <button type="button" class="secondary" data-action="edit">编辑</button>
        <button type="button" class="warning" data-action="delete">删除</button>
      </div>
    `;
    node.querySelector('[data-action="edit"]').addEventListener("click", () => openModelConfigModal(config));
    node.querySelector('[data-action="delete"]').addEventListener("click", () => deleteModelConfig(config.id));
    return node;
  }));
}

function updateAiReviewModelUi(selectedModel = aiReviewTaskForm.elements.model?.value || "", selectedConfigId = aiReviewTaskForm.elements.modelConfigId?.value || "") {
  const usingCustomApi = aiReviewTaskForm.elements.provider.value === "custom_api";
  aiReviewModelConfigWrap.hidden = !usingCustomApi;
  aiReviewModelWrap.hidden = !usingCustomApi;
  if (!usingCustomApi) {
    aiReviewModelHelp.textContent = "使用 OpenClaw 当前默认模型时，不需要在这里选择 API 或模型。";
    return;
  }

  aiReviewModelConfig.replaceChildren(...state.modelConfigs.map((config) => {
    const option = document.createElement("option");
    option.value = config.id;
    option.textContent = config.name;
    return option;
  }));
  if (selectedConfigId && state.modelConfigs.some((config) => config.id === selectedConfigId)) {
    aiReviewModelConfig.value = selectedConfigId;
  }

  if (!state.modelConfigs.length) {
    aiReviewModelHelp.textContent = "还没有模型配置。请先到“模型配置”添加 API 配置和模型列表。";
    aiReviewModel.replaceChildren();
    return;
  }

  if (!state.modelConfigs.some((config) => config.id === aiReviewModelConfig.value)) {
    aiReviewModelConfig.value = state.modelConfigs[0].id;
  }
  const config = state.modelConfigs.find((item) => item.id === aiReviewModelConfig.value);
  const models = config?.models || [];
  aiReviewModel.replaceChildren(...models.map((model) => {
    const option = document.createElement("option");
    option.value = model;
    option.textContent = model;
    return option;
  }));
  if (selectedModel && models.includes(selectedModel)) aiReviewModel.value = selectedModel;
  aiReviewModelHelp.textContent = config
    ? `当前使用 ${config.name}；Key 从环境变量 ${config.apiKeyEnv || "未配置"} 读取。`
    : "";
}

async function loadAiReviewTasks(options = {}) {
  try {
    const data = await api("/api/ai-review-tasks");
    state.aiReviewTasks = data.reviewTasks || [];
    renderAiReviewTaskChoices();
    renderAiReviewPanel();
    updateNavSummary();
  } catch (error) {
    state.aiReviewTasks = [];
    renderAiReviewTaskChoices();
    renderAiReviewPanel();
    if (!options.quiet) showStatus(`读取 AI 审核任务失败：${errorMessage(error)}`, "error");
  }
}

async function submitAiReviewTask(event) {
  event.preventDefault();
  await withUiLock(async () => {
    const form = new FormData(aiReviewTaskForm);
    const intervalMinutes = Number(form.get("intervalMinutes") || 5);
    const selectedTaskIds = [...aiReviewTaskChoices.querySelectorAll('input[type="checkbox"]:checked')].map((input) => input.value);
    const provider = String(form.get("provider") || "openclaw_default");
    const id = textValue(form.get("id"));
    const existingTask = state.aiReviewTasks.find((reviewTask) => reviewTask.id === id);
    const payload = {
      id,
      name: textValue(form.get("name")) || "AI 审核任务",
      enabled: existingTask ? existingTask.enabled !== false : true,
      taskIds: selectedTaskIds,
      provider,
      modelConfigId: provider === "custom_api" ? textValue(form.get("modelConfigId")) : undefined,
      model: provider === "custom_api" ? textValue(form.get("model")) : undefined,
      mode: String(form.get("mode") || "balanced"),
      instructions: textValue(form.get("instructions")),
      intervalMs: Math.max(1, intervalMinutes) * 60_000,
      maxItemsPerRun: Math.max(0, Number(form.get("maxItemsPerRun") || 0)),
      maxItemsPerDay: Math.max(0, Number(form.get("maxItemsPerDay") || 0)),
      maxItemsPerMonth: Math.max(0, Number(form.get("maxItemsPerMonth") || 0)),
      onError: "hold",
    };
    const result = await api("/api/ai-review-tasks", { method: "POST", body: payload });
    aiReviewTaskStatus.textContent = result.created ? "已创建 AI 审核任务" : "已保存 AI 审核任务";
    await refresh();
    closeAiReviewTaskModal();
  }, "保存 AI 审核任务失败");
}

async function runAiReviewTask(reviewTaskId) {
  await withUiLock(async () => {
    const data = await api(`/api/ai-review-tasks/${encodeURIComponent(reviewTaskId)}/run`, { method: "POST" });
    await refresh();
    const result = data.result;
    showStatus(`AI 审核任务已运行：审核 ${result.reviewed} 条，通过 ${result.approved} 条，拒绝 ${result.rejected} 条。`, result.failures ? "error" : "ok");
  }, "运行 AI 审核任务失败");
}

async function toggleAiReviewTask(reviewTask) {
  const willEnable = reviewTask.enabled === false;
  await withUiLock(async () => {
    await api("/api/ai-review-tasks", {
      method: "POST",
      body: {
        id: reviewTask.id,
        name: reviewTask.name,
        enabled: willEnable,
        taskIds: reviewTask.taskIds || [],
        provider: reviewTask.provider || "openclaw_default",
        modelConfigId: reviewTask.provider === "custom_api" ? reviewTask.modelConfigId : undefined,
        model: reviewTask.provider === "custom_api" ? reviewTask.model : undefined,
        mode: reviewTask.mode || "balanced",
        instructions: reviewTask.instructions || defaultAiReviewInstructions,
        intervalMs: reviewTask.intervalMs || 300_000,
        maxItemsPerRun: reviewTask.maxItemsPerRun ?? 10,
        maxItemsPerDay: reviewTask.maxItemsPerDay ?? 50,
        maxItemsPerMonth: reviewTask.maxItemsPerMonth ?? 1000,
        onError: reviewTask.onError || "hold",
      },
    });
    await refresh();
    showStatus(willEnable ? "AI 审核任务已启用" : "AI 审核任务已暂停", "ok");
  }, willEnable ? "启用 AI 审核任务失败" : "暂停 AI 审核任务失败");
}

async function deleteAiReviewTask(reviewTask) {
  if (!confirm(`确定删除 AI 审核任务“${reviewTask.name}”吗？监控任务本身不会被删除。`)) return;
  await withUiLock(async () => {
    await api(`/api/ai-review-tasks/${encodeURIComponent(reviewTask.id)}/delete`, { method: "POST", body: { confirmDelete: true } });
    await refresh();
    showStatus("AI 审核任务已删除", "ok");
  }, "删除 AI 审核任务失败");
}

function openAiReviewTaskModal(reviewTask = null) {
  clearAiReviewTaskForm();
  if (reviewTask) fillAiReviewTaskForm(reviewTask);
  else {
    aiReviewDialogTitle.textContent = "添加 AI 审核任务";
    renderAiReviewTaskChoices([]);
    updateAiReviewModelUi();
  }
  aiReviewTaskModal.hidden = false;
  aiReviewTaskForm.elements.name.focus();
}

function closeAiReviewTaskModal() {
  aiReviewTaskModal.hidden = true;
  aiReviewTaskStatus.textContent = "";
  if (aiReviewTaskDropdown) aiReviewTaskDropdown.open = false;
}

function clearAiReviewTaskForm() {
  aiReviewTaskForm.reset();
  aiReviewTaskForm.elements.id.value = "";
  aiReviewDialogTitle.textContent = "添加 AI 审核任务";
  aiReviewTaskForm.elements.provider.value = "openclaw_default";
  aiReviewTaskForm.elements.mode.value = "balanced";
  aiReviewTaskForm.elements.intervalMinutes.value = "5";
  aiReviewTaskForm.elements.maxItemsPerRun.value = "10";
  aiReviewTaskForm.elements.maxItemsPerDay.value = "50";
  aiReviewTaskForm.elements.maxItemsPerMonth.value = "1000";
  aiReviewTaskForm.elements.instructions.value = defaultAiReviewInstructions;
  renderAiReviewTaskChoices();
  updateAiReviewModelUi();
  aiReviewTaskStatus.textContent = "";
}

async function backupDataNow() {
  await withUiLock(async () => {
    const data = await api("/api/backup", { method: "POST" });
    await loadAudit({ quiet: true });
    const backupName = data.result.backupDir.split(/[\\/]/).pop();
    showStatus(`已备份数据：${backupName}`, "ok");
  }, "备份数据失败");
}

async function runDue() {
  await withUiLock(async () => {
    const result = await api("/api/worker/run-due", { method: "POST" });
    await refresh();
    const delivered = result.summary.results.reduce((total, item) => total + item.delivered, 0);
    const failed = result.summary.results.reduce((total, item) => total + item.deliveryFailures, 0);
    const review = result.summary.review;
    const reviewText = review?.reviewed > 0 ? `，AI 审核 ${review.reviewed} 条` : "";
    const deferredText = review?.deferred > 0 ? `，留到下轮 ${review.deferred} 条` : "";
    const sentText = delivered > 0 ? `，已发微信 ${delivered} 条` : review?.delivered > 0 ? `，已发微信 ${review.delivered} 条` : "";
    const failedText = failed > 0 ? `，发送失败 ${failed} 条` : review?.deliveryFailures > 0 ? `，发送失败 ${review.deliveryFailures} 条` : "";
    const reviewFailed = review?.failures > 0;
    showStatus(`到期任务运行完成：运行 ${result.summary.dueTaskCount} 个，跳过 ${result.summary.skippedTaskCount} 个${reviewText}${deferredText}${sentText}${failedText}。`, failed === 0 && !review?.deliveryFailures && !reviewFailed ? "ok" : "error");
  }, "运行到期任务失败");
}

async function loadPersonas() {
  const [personaData, agentData] = await Promise.all([
    api("/api/personas"),
    api("/api/openclaw/agents"),
  ]);
  state.personas = personaData.personas || [];
  state.activePersonaId = personaData.activePersonaId || null;
  state.openClawSoul = personaData.openClawSoul || "";
  state.openClawAgentId = personaData.openClawAgentId || "wechat-lite";
  state.openClawWorkspaceDir = personaData.openClawWorkspaceDir || "";
  state.personaAgents = agentData.agents || [];
  if (!state.selectedPersonaAgentId) {
    state.selectedPersonaAgentId = agentData.defaultAgentId || state.personaAgents[0]?.id || state.openClawAgentId || "";
  }
  renderPersonas();
}

async function submitPersona(event) {
  event.preventDefault();
  await withUiLock(async () => {
    personaStatus.textContent = "保存中";
    const form = new FormData(personaForm);
    const payload = {
      id: textValue(form.get("id")),
      name: textValue(form.get("name")),
      description: textValue(form.get("description")),
      soul: textValue(form.get("soul")),
      agents: "",
      user: "",
      characterCardJson: textValue(personaForm.dataset.characterCardJson),
      characterCardFileName: textValue(personaForm.dataset.characterCardFileName),
      characterCardSourceName: textValue(personaForm.dataset.characterCardSourceName),
    };
    const result = await api("/api/personas", { method: "POST", body: payload, timeoutMs: 12_000, timeoutLabel: "保存角色卡" });
    personaStatus.textContent = result.created ? "已创建角色卡" : "已更新角色卡";
    await loadPersonas();
    closePersonaModal();
    showStatus(`角色卡已保存：${result.persona.name}`, "ok");
  }, "保存角色卡失败", (message) => {
    personaStatus.textContent = `保存失败：${message}`;
  });
}

async function importCharacterCardIntoPersona() {
  await withUiLock(async () => {
    characterCardStatus.textContent = "解析中";
    const form = new FormData(personaForm);
    const file = form.get("cardFile");
    const cardJson = file instanceof File && file.size > 0
      ? await readCharacterCardFile(file)
      : String(form.get("cardJson") || "");
    const result = await api("/api/personas/render-card", {
      method: "POST",
      body: {
        cardJson,
        personaName: personaForm.elements.name.value.trim(),
        fileName: file instanceof File && file.size > 0 ? file.name : "",
      },
      timeoutMs: 10_000,
      timeoutLabel: "解析角色卡",
    });
    if (!personaForm.elements.name.value.trim()) personaForm.elements.name.value = result.name || result.sourceName || "角色卡人设";
    personaForm.elements.soul.value = result.soul || "";
    personaForm.dataset.characterCardJson = result.cardJson || cardJson;
    personaForm.dataset.characterCardFileName = result.fileName || (file instanceof File && file.size > 0 ? file.name : "");
    personaForm.dataset.characterCardSourceName = result.sourceName || result.name || "";
    updateCardFileName();
    updateTranslationEstimate();
    characterCardStatus.textContent = "已导入到 SOUL.md，可以继续编辑后保存";
    showStatus(`角色卡已解析：${result.sourceName || result.name}`, "ok");
  }, "导入角色卡失败", (message) => {
    characterCardStatus.textContent = `导入失败：${message}`;
  });
}

async function translatePersonaFiles() {
  const selection = requirePersonaAiSelection("AI 翻译");
  if (!selection) return;
  const { config, model } = selection;
  const targetLanguage = personaForm.elements.translateTargetLanguage.value.trim() || "中文";
  const targetFile = "soul";
  const settings = personaTranslateSettings();
  const estimate = translationEstimateInfo(targetFile, settings);
  await withUiLock(async () => {
    translationStatus.textContent = `正在用 ${config.name} / ${model} 翻译 ${translateTargetFileLabel(targetFile)} 为 ${targetLanguage}，约 ${estimate.parts} 段，预计 ${estimate.label}。请保持页面打开。`;
    startTranslationProgress(estimate);
    const result = await api("/api/personas/translate", {
      method: "POST",
      body: {
        modelConfigId: config.id,
        model,
        targetLanguage,
        targetFile,
        chunkChars: settings.chunkChars,
        timeoutSeconds: settings.timeoutSeconds,
        maxTokens: settings.maxTokens,
        retryOnLength: settings.retryOnLength,
        ...apiKeyPayload(localModelApiKey(config.id)),
        soul: personaForm.elements.soul.value,
        agents: "",
        user: "",
      },
      timeoutLabel: "AI 翻译人设",
    });
    const updatedFiles = applyTranslatedPersonaFiles(result.files || {}, result.targetFile || targetFile);
    finishTranslationProgress(result.durationMs || 0);
    updateTranslationEstimate();
    translationStatus.textContent = `AI 翻译完成：已覆盖 ${updatedFiles}，用时 ${formatDuration(result.durationMs || 0)}。记得保存角色卡。`;
    showStatus("AI 已翻译当前 SOUL.md", "ok");
  }, "AI 翻译人设失败", (message) => {
    failTranslationProgress(message);
    translationStatus.textContent = `AI 翻译失败：${message}`;
  });
}

function updateCardFileName() {
  const file = cardFileInput.files?.[0];
  if (file) {
    cardFileName.textContent = `${file.name}（${formatFileSize(file.size)}）`;
    return;
  }
  const storedFileName = personaForm.dataset.characterCardFileName || "";
  const storedSourceName = personaForm.dataset.characterCardSourceName || "";
  if (storedFileName || storedSourceName || personaForm.dataset.characterCardJson) {
    cardFileName.textContent = `已导入：${storedFileName || storedSourceName || "角色卡 JSON"}`;
    return;
  }
  cardFileName.textContent = "未选择文件";
}

async function characterCardJsonFromForm(form) {
  const file = form.get("cardFile");
  if (file instanceof File && file.size > 0) {
    const cardJson = await readCharacterCardFile(file);
    personaForm.dataset.characterCardJson = cardJson;
    personaForm.dataset.characterCardFileName = file.name;
    return cardJson;
  }
  const pasted = String(form.get("cardJson") || "").trim();
  if (pasted) {
    personaForm.dataset.characterCardJson = pasted;
    personaForm.dataset.characterCardFileName = "";
    return pasted;
  }
  return personaForm.dataset.characterCardJson || "";
}

function updateTranslationEstimate() {
  const targetFile = "soul";
  const settings = personaTranslateSettings();
  const estimate = translationEstimateInfo(targetFile, settings);
  translationEstimate.textContent = `${translateTargetFileLabel(targetFile)} 当前约 ${estimate.parts} 段，预计 ${estimate.label}。当前设置：每段约 ${settings.chunkChars} 字符，单段超时 ${settings.timeoutSeconds} 秒，输出预算 ${settings.maxTokens} tokens。`;
}

function translationEstimateInfo(targetFile, settings = personaTranslateSettings()) {
  const length = personaTranslationSourceLength(targetFile);
  const parts = Math.max(1, Math.ceil(length / settings.chunkChars));
  const minSeconds = Math.max(20, parts * Math.max(18, Math.round(settings.timeoutSeconds * 0.35)));
  const maxSeconds = Math.max(50, parts * Math.max(35, Math.round(settings.timeoutSeconds * 0.9)));
  return { length, parts, minSeconds, maxSeconds, label: formatEstimateRange(minSeconds, maxSeconds) };
}

function personaTranslateSettings() {
  return {
    chunkChars: clampInteger(personaForm.elements.translateChunkChars.value, defaultPersonaTranslateSettings.chunkChars, 600, 6000),
    timeoutSeconds: clampInteger(personaForm.elements.translateTimeoutSeconds.value, defaultPersonaTranslateSettings.timeoutSeconds, 30, 180),
    maxTokens: clampInteger(personaForm.elements.translateMaxTokens.value, defaultPersonaTranslateSettings.maxTokens, 1000, 16000),
    retryOnLength: personaForm.elements.translateRetryOnLength.checked,
  };
}

function clampInteger(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function loadPersonaTranslateSettings() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(localPersonaTranslateSettingsKey) || "{}") || {};
  } catch {
    saved = {};
  }
  personaForm.elements.translateChunkChars.value = clampInteger(saved.chunkChars, defaultPersonaTranslateSettings.chunkChars, 600, 6000);
  personaForm.elements.translateTimeoutSeconds.value = clampInteger(saved.timeoutSeconds, defaultPersonaTranslateSettings.timeoutSeconds, 30, 180);
  personaForm.elements.translateMaxTokens.value = clampInteger(saved.maxTokens, defaultPersonaTranslateSettings.maxTokens, 1000, 16000);
  personaForm.elements.translateRetryOnLength.checked = saved.retryOnLength === undefined ? defaultPersonaTranslateSettings.retryOnLength : saved.retryOnLength !== false;
}

function savePersonaTranslateSettings() {
  localStorage.setItem(localPersonaTranslateSettingsKey, JSON.stringify(personaTranslateSettings()));
}

function loadPersonaPromptTemplates() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(localPersonaPromptTemplatesKey) || "{}") || {};
  } catch {
    saved = {};
  }
  agentsPriorityTemplate.value = safePromptTemplate(saved.agents, defaultAgentsPriorityPrompt);
  userPriorityTemplate.value = safePromptTemplate(saved.user, defaultUserPriorityPrompt);
}

function savePersonaPromptTemplates() {
  localStorage.setItem(localPersonaPromptTemplatesKey, JSON.stringify({
    agents: safePromptTemplate(agentsPriorityTemplate.value, defaultAgentsPriorityPrompt),
    user: safePromptTemplate(userPriorityTemplate.value, defaultUserPriorityPrompt),
  }));
}

function resetPersonaPromptTemplates() {
  agentsPriorityTemplate.value = defaultAgentsPriorityPrompt;
  userPriorityTemplate.value = defaultUserPriorityPrompt;
  savePersonaPromptTemplates();
  agentPersonaStatus.textContent = "已恢复默认建议模板。";
}

function safePromptTemplate(value, fallback) {
  const text = String(value || "").trim();
  return text.length > 12_000 ? text.slice(0, 12_000) : text || fallback;
}

function promptTemplateWithMarker(value, fallback, marker) {
  const text = safePromptTemplate(value, fallback);
  return text.includes(marker) ? text : `${marker}\n\n${text}`;
}

function formatEstimateRange(minSeconds, maxSeconds) {
  const format = (seconds) => seconds < 90 ? `${seconds} 秒` : `${Math.ceil(seconds / 60)} 分钟`;
  return `${format(minSeconds)} 到 ${format(maxSeconds)}`;
}

function startTranslationProgress(estimate) {
  stopTranslationProgress();
  translationProgress.hidden = false;
  translationProgressBar.style.width = "4%";
  const startedAt = Date.now();
  const expectedMs = Math.max(30_000, estimate.parts * 30_000);
  translationProgressText.textContent = `已开始，0%，已用时 0 秒，预计 ${estimate.label}`;
  translationProgressTimer = setInterval(() => {
    const elapsedMs = Date.now() - startedAt;
    const elapsedSeconds = Math.floor(elapsedMs / 1000);
    const progress = Math.min(95, Math.round((elapsedMs / expectedMs) * 90) + 4);
    translationProgressBar.style.width = `${progress}%`;
    translationProgressText.textContent = `翻译中，约 ${progress}%，已用时 ${formatDuration(elapsedMs)}，预计 ${estimate.label}`;
  }, 1000);
}

function stopTranslationProgress() {
  if (translationProgressTimer) {
    clearInterval(translationProgressTimer);
    translationProgressTimer = null;
  }
}

function finishTranslationProgress(durationMs) {
  stopTranslationProgress();
  translationProgress.hidden = false;
  translationProgressBar.style.width = "100%";
  translationProgressText.textContent = `翻译完成，用时 ${formatDuration(durationMs)}`;
}

function failTranslationProgress(message) {
  stopTranslationProgress();
  translationProgress.hidden = false;
  translationProgressText.textContent = `翻译失败：${message}`;
}

function hideTranslationProgress() {
  stopTranslationProgress();
  translationProgress.hidden = true;
  translationProgressBar.style.width = "0%";
  translationProgressText.textContent = "准备翻译";
  translationStatus.textContent = "";
}

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes)) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function personaTranslationSourceLength(targetFile) {
  if (targetFile === "soul") return personaForm.elements.soul.value.length;
  return personaForm.elements.soul.value.length;
}

function applyTranslatedPersonaFiles(files, targetFile) {
  const fields = targetFile === "all" ? ["soul", "agents", "user"] : [targetFile];
  const updated = [];
  fields.forEach((field) => {
    const value = files[field];
    if (typeof value !== "string") return;
    if (!value.trim()) return;
    personaForm.elements[field].value = value;
    updated.push(translateTargetFileLabel(field));
  });
  if (!updated.length) throw new Error("AI 翻译结果为空，原文已保留，请重试");
  return updated.join("、");
}

function translateTargetFileLabel(value) {
  return {
    soul: "SOUL.md",
  }[value] || "SOUL.md";
}

function requirePersonaAiSelection(actionLabel) {
  if (!state.personaAiEnabled) {
    translationStatus.textContent = `请先在角色管理页面启用 AI 翻译，并选择 API 配置和模型。`;
    showStatus(`角色管理的 ${actionLabel} 还没有启用`, "error");
    return null;
  }
  if (state.personaAiProvider !== "model_config") {
    translationStatus.textContent = "本地龙虾 / OpenClaw 作为 AI 翻译来源还没有接入稳定调用，请先使用模型配置里的 API。";
    showStatus("请先选择模型配置里的 API", "error");
    return null;
  }
  const config = selectedPersonaAiModelConfig();
  const model = state.personaAiModel || config?.models?.[0] || "";
  if (!config || !model) {
    translationStatus.textContent = "请先在角色管理页选择一套有模型的 API 配置。";
    showStatus(`缺少 ${actionLabel} 模型配置`, "error");
    return null;
  }
  return { config, model };
}

function selectedPersonaAgent() {
  return state.personaAgents.find((agent) => agent.id === state.selectedPersonaAgentId) || state.personaAgents[0] || null;
}

function selectPersonaAgent(agentId) {
  state.selectedPersonaAgentId = agentId;
  renderPersonas();
}

function renderPersonas() {
  const agent = selectedPersonaAgent();
  personaSummary.textContent = `${state.personas.length} 张角色卡${agent ? `，目标 Agent：${agent.name}` : ""}`;
  renderPersonaAgentSelect();
  if (agent) {
    personaAgentBanner.innerHTML = `<strong>${escapeHtml(agent.name)}</strong><span>${escapeHtml(agent.workspaceDir)}</span>`;
  } else {
    personaAgentBanner.textContent = "没有读取到本机 OpenClaw Agent。";
  }
  updateNavSummary();
  if (state.previewPersonaId && !state.personas.some((persona) => persona.id === state.previewPersonaId)) {
    state.previewPersonaId = "";
    state.previewPersonaSoul = "";
  }
  const visiblePersonas = filteredPersonas();
  updatePersonaLibraryControls(visiblePersonas);

  if (!state.personas.length) {
    personaList.innerHTML = '<div class="empty">暂无角色卡。可以点击“添加角色卡”，导入 JSON/PNG 或手动编写 SOUL.md。</div>';
    personaExport.hidden = true;
    personaExport.innerHTML = "";
    state.previewPersonaId = "";
    state.previewPersonaSoul = "";
    return;
  }
  if (!visiblePersonas.length) {
    personaList.innerHTML = '<div class="empty">没有匹配的角色卡。</div>';
    personaExport.hidden = true;
    personaExport.innerHTML = "";
    return;
  }

  personaList.replaceChildren(...visiblePersonas.map((persona) => {
    const item = document.createElement("article");
    item.className = "personaItem";
    item.innerHTML = `
      <div class="taskTitle">
        <div>
          <strong class="personaCardName">${escapeHtml(persona.name)}</strong>
          <div class="metaRow">
            <span>${escapeHtml(formatDateTime(persona.updatedAt) || "角色卡")}</span>
          </div>
        </div>
        <div class="personaCardActions">
          <button type="button" class="secondary" data-action="edit">编辑</button>
          <button type="button" class="secondary" data-action="preview">${state.previewPersonaId === persona.id ? "收起内容" : "查看内容"}</button>
          <button type="button" class="secondary" data-action="history">${state.historyPersonaId === persona.id ? "收起历史" : "历史"}</button>
          <button type="button" class="warning" data-action="apply">应用</button>
          <button type="button" class="warning" data-action="delete">删除</button>
        </div>
      </div>
      ${state.previewPersonaId === persona.id ? renderPersonaInlinePreview(persona) : ""}
      ${state.historyPersonaId === persona.id ? renderPersonaHistory(persona) : ""}
    `;
    item.querySelector('[data-action="edit"]').addEventListener("click", () => openPersonaModal(persona));
    item.querySelector('[data-action="preview"]').addEventListener("click", () => exportPersona(persona.id));
    item.querySelector('[data-action="history"]').addEventListener("click", () => togglePersonaHistory(persona.id));
    item.querySelector('[data-action="apply"]').addEventListener("click", () => applyPersonaToAgent(persona));
    item.querySelector('[data-action="delete"]').addEventListener("click", () => deletePersona(persona));
    item.querySelectorAll("[data-persona-rollback]").forEach((button) => {
      button.addEventListener("click", () => rollbackPersona(button.dataset.personaRollback, button.dataset.revisionId));
    });
    return item;
  }));
}

function renderPersonaHistory(persona) {
  const history = state.personaHistoryById[persona.id] || [];
  if (!history.length) {
    return '<div class="inlinePersonaPreview"><div class="empty">还没有历史版本。编辑并保存一次后，这里会保留上一版。</div></div>';
  }
  return `
    <div class="inlinePersonaPreview">
      ${history.map((revision) => `
        <article class="runItem">
          <strong>${escapeHtml(revision.name || persona.name)}</strong>
          <span>${escapeHtml(formatDateTime(revision.savedAt) || revision.savedAt || "")}</span>
          <span>${escapeHtml(historySummary(revision))}</span>
          <button type="button" class="secondary" data-persona-rollback="${escapeHtml(persona.id)}" data-revision-id="${escapeHtml(revision.revisionId)}">回滚</button>
        </article>
      `).join("")}
    </div>
  `;
}

function historySummary(revision) {
  const parts = [];
  if (revision.soul) parts.push(`SOUL ${revision.soul.length} 字`);
  if (revision.agents) parts.push(`AGENTS ${revision.agents.length} 字`);
  if (revision.user) parts.push(`USER ${revision.user.length} 字`);
  return parts.join("，") || "空版本";
}

async function togglePersonaHistory(personaId) {
  if (state.historyPersonaId === personaId) {
    state.historyPersonaId = "";
    renderPersonas();
    return;
  }
  await withUiLock(async () => {
    const result = await api(`/api/personas/${encodeURIComponent(personaId)}/history`);
    state.historyPersonaId = personaId;
    state.personaHistoryById[personaId] = result.history || [];
    renderPersonas();
    showStatus("已展开角色卡历史", "ok");
  }, "读取角色卡历史失败");
}

async function rollbackPersona(personaId, revisionId) {
  const persona = state.personas.find((item) => item.id === personaId);
  if (!persona || !revisionId) return;
  if (!window.confirm(`确认把“${persona.name}”回滚到这个历史版本吗？\n\n这只会更新 Watchtower 角色卡草稿，不会写回 OpenClaw Agent。当前版本会先进入历史。`)) return;
  await withUiLock(async () => {
    await api(`/api/personas/${encodeURIComponent(personaId)}/rollback`, {
      method: "POST",
      body: { revisionId, confirmRollback: true },
    });
    await loadPersonas();
    const result = await api(`/api/personas/${encodeURIComponent(personaId)}/history`);
    state.historyPersonaId = personaId;
    state.personaHistoryById[personaId] = result.history || [];
    renderPersonas();
    showStatus("角色卡已回滚，未写回 OpenClaw Agent", "ok");
  }, "回滚角色卡失败");
}

function filteredPersonas() {
  const query = state.personaSearch.trim().toLowerCase();
  if (!query) return state.personas;
  return state.personas.filter((persona) => [
    persona.name,
    persona.description,
    persona.characterCardFileName,
    persona.characterCardSourceName,
    persona.soul,
  ].some((value) => String(value || "").toLowerCase().includes(query)));
}

function updatePersonaLibraryControls(visiblePersonas = filteredPersonas()) {
  if (personaSearchInput.value !== state.personaSearch) personaSearchInput.value = state.personaSearch;
  void visiblePersonas;
}

function renderPersonaInlinePreview(persona) {
  const content = state.previewPersonaSoul || persona.soul || "";
  return `
    <div class="inlinePersonaPreview">
      <details class="previewBlock" open>
        <summary>SOUL.md${content ? "" : "（未填写）"}</summary>
        <pre class="previewText">${escapeHtml(content || "这张角色卡没有填写 SOUL.md。")}</pre>
      </details>
      <p class="muted">应用到 Agent 时只覆盖当前 Agent 的 SOUL.md。</p>
    </div>
  `;
}

function renderPersonaAgentSelect() {
  personaAgentSelect.replaceChildren(...state.personaAgents.map((agent) => {
    const option = document.createElement("option");
    option.value = agent.id;
    option.textContent = agent.name;
    return option;
  }));
  if (state.selectedPersonaAgentId) personaAgentSelect.value = state.selectedPersonaAgentId;
  personaAgentSelect.disabled = state.personaAgents.length === 0;
  editAgentPersonaBtn.disabled = state.personaAgents.length === 0;
}

function updatePersonaAiUi() {
  state.personaAiEnabled = personaAiEnabled.checked;
  state.personaAiProvider = personaAiProvider.value || "model_config";
  if (personaAiModelConfig.value) state.personaAiModelConfigId = personaAiModelConfig.value;
  if (personaAiModel.value) state.personaAiModel = personaAiModel.value;
  personaAiSettings.hidden = !state.personaAiEnabled;

  const configs = state.modelConfigs.filter((config) => config.models?.length);
  personaAiModelConfig.replaceChildren(...configs.map((config) => {
    const option = document.createElement("option");
    option.value = config.id;
    option.textContent = config.name;
    return option;
  }));

  if (state.personaAiModelConfigId && configs.some((config) => config.id === state.personaAiModelConfigId)) {
    personaAiModelConfig.value = state.personaAiModelConfigId;
  } else if (configs[0]) {
    personaAiModelConfig.value = configs[0].id;
    state.personaAiModelConfigId = configs[0].id;
  } else {
    state.personaAiModelConfigId = "";
  }

  const selectedConfig = selectedPersonaAiModelConfig();
  const models = selectedConfig?.models || [];
  personaAiModel.replaceChildren(...models.map((model) => {
    const option = document.createElement("option");
    option.value = model;
    option.textContent = model;
    return option;
  }));

  if (state.personaAiModel && models.includes(state.personaAiModel)) {
    personaAiModel.value = state.personaAiModel;
  } else {
    state.personaAiModel = models[0] || "";
    if (state.personaAiModel) personaAiModel.value = state.personaAiModel;
  }

  personaAiModelConfig.disabled = !state.personaAiEnabled || !configs.length || state.personaAiProvider !== "model_config";
  personaAiModel.disabled = !state.personaAiEnabled || !models.length || state.personaAiProvider !== "model_config";
  if (!state.personaAiEnabled) {
    personaAiStatus.textContent = "";
  } else if (!configs.length) {
    personaAiStatus.textContent = "还没有可用模型。请先到“模型配置”添加 API 配置并启用至少一个模型。";
  } else if (state.personaAiProvider !== "model_config") {
    personaAiStatus.textContent = "本地龙虾 / OpenClaw 翻译入口会单独接入；当前请使用模型配置里的 API。";
  } else {
    personaAiStatus.textContent = "";
  }
}

function selectedPersonaAiModelConfig() {
  state.personaAiModelConfigId = personaAiModelConfig.value || state.personaAiModelConfigId;
  return state.modelConfigs.find((config) => config.id === state.personaAiModelConfigId) || null;
}

function openPersonaModal(persona = null) {
  clearPersonaForm();
  if (persona) {
    personaDialogTitle.textContent = "编辑角色卡";
    personaForm.elements.id.value = persona.id;
    personaForm.elements.name.value = persona.name || "";
    personaForm.elements.description.value = persona.description || "";
    personaForm.elements.soul.value = persona.soul || "";
    personaForm.dataset.characterCardJson = persona.characterCardJson || "";
    personaForm.dataset.characterCardFileName = persona.characterCardFileName || "";
    personaForm.dataset.characterCardSourceName = persona.characterCardSourceName || "";
    personaStatus.textContent = "";
  }
  personaModal.hidden = false;
  updateCardFileName();
  updateTranslationEstimate();
  personaForm.elements.name.focus();
}

function closePersonaModal() {
  if (activeExpandedTextarea && personaModal.contains(activeExpandedTextarea)) closeTextEditorModal();
  personaModal.hidden = true;
  personaStatus.textContent = "";
  characterCardStatus.textContent = "";
  stopTranslationProgress();
}

function enhanceTextareas(root = document) {
  const textareas = root instanceof HTMLTextAreaElement
    ? [root]
    : Array.from(root.querySelectorAll("textarea"));
  textareas.forEach((textarea) => {
    if (textarea.id === "textEditorTextarea" || textarea.hidden || textarea.dataset.expandEnhanced === "true") return;
    textarea.dataset.expandEnhanced = "true";
    const wrapper = document.createElement("div");
    wrapper.className = "textareaShell";
    textarea.parentNode.insertBefore(wrapper, textarea);
    wrapper.appendChild(textarea);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "textareaExpandButton";
    button.textContent = "⛶";
    button.title = "放大编辑";
    button.setAttribute("aria-label", "放大编辑");
    button.addEventListener("click", () => openTextEditorModal(textarea));
    wrapper.appendChild(button);
  });
}

function openTextEditorModal(textarea) {
  activeExpandedTextarea = textarea;
  const title = textareaLabelText(textarea);
  textEditorTitle.textContent = title ? `放大编辑：${title}` : "放大编辑";
  textEditorSubtitle.textContent = "在弹窗里滚动和编辑完整内容，修改会实时同步到原文本框。";
  textEditorTextarea.value = textarea.value;
  textEditorStatus.textContent = "编辑会实时同步回原文本框。";
  textEditorModal.hidden = false;
  requestAnimationFrame(() => textEditorTextarea.focus());
}

function closeTextEditorModal() {
  syncExpandedTextarea();
  textEditorModal.hidden = true;
  textEditorTextarea.value = "";
  textEditorStatus.textContent = "";
  activeExpandedTextarea = null;
}

function syncExpandedTextarea() {
  if (!activeExpandedTextarea) return;
  activeExpandedTextarea.value = textEditorTextarea.value;
  activeExpandedTextarea.dispatchEvent(new Event("input", { bubbles: true }));
  activeExpandedTextarea.dispatchEvent(new Event("change", { bubbles: true }));
  textEditorStatus.textContent = "已同步到原文本框。";
}

function stopEditableModalKeyPropagation(event) {
  if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) {
    event.stopPropagation();
  }
}

function textareaLabelText(textarea) {
  const label = textarea.closest("label");
  if (!label) return textarea.getAttribute("aria-label") || textarea.name || "";
  for (const node of label.childNodes) {
    if (node.nodeType === Node.TEXT_NODE && node.textContent.trim()) return node.textContent.trim();
  }
  return textarea.getAttribute("aria-label") || textarea.name || "";
}

function clearPersonaForm() {
  personaForm.reset();
  personaForm.elements.id.value = "";
  personaForm.elements.translateTargetLanguage.value = "中文";
  loadPersonaTranslateSettings();
  delete personaForm.dataset.characterCardJson;
  delete personaForm.dataset.characterCardFileName;
  delete personaForm.dataset.characterCardSourceName;
  personaDialogTitle.textContent = "添加角色卡";
  personaStatus.textContent = "";
  characterCardStatus.textContent = "";
  translationStatus.textContent = "";
  updateCardFileName();
  updateTranslationEstimate();
  hideTranslationProgress();
}

async function exportPersona(personaId) {
  if (state.previewPersonaId === personaId) {
    state.previewPersonaId = "";
    state.previewPersonaSoul = "";
    renderPersonas();
    return;
  }
  await withUiLock(async () => {
    const result = await api(`/api/personas/${encodeURIComponent(personaId)}/export-files`);
    const content = result.files?.["SOUL.md"] || "";
    state.previewPersonaId = personaId;
    state.previewPersonaSoul = content;
    personaExport.hidden = true;
    personaExport.innerHTML = "";
    renderPersonas();
    showStatus("已展开角色卡内容", "ok");
  }, "查看角色卡内容失败");
}

async function readCharacterCardFile(file) {
  const name = file.name.toLowerCase();
  if (name.endsWith(".json") || file.type === "application/json") {
    return await file.text();
  }
  if (name.endsWith(".png") || file.type === "image/png") {
    const chunks = extractPngTextChunks(await file.arrayBuffer());
    const raw = chunks.chara || chunks.ccv3 || chunks.Character || chunks.character || Object.values(chunks).find((value) => looksLikeJson(value));
    if (!raw) throw new Error("没有在 PNG 里找到可识别的角色卡数据");
    return decodeCharacterCardText(raw);
  }
  throw new Error("只支持 JSON 或 PNG 角色卡文件");
}

function extractPngTextChunks(buffer) {
  const bytes = new Uint8Array(buffer);
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!signature.every((value, index) => bytes[index] === value)) {
    throw new Error("PNG 文件格式不正确");
  }
  const decoder = new TextDecoder();
  const chunks = {};
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = readUint32(bytes, offset);
    const type = decoder.decode(bytes.slice(offset + 4, offset + 8));
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) break;
    const data = bytes.slice(dataStart, dataEnd);
    if (type === "tEXt") {
      const zero = data.indexOf(0);
      if (zero > 0) chunks[decoder.decode(data.slice(0, zero))] = decoder.decode(data.slice(zero + 1));
    }
    if (type === "iTXt") {
      const parts = splitNullSeparated(data, 5);
      if (parts.length === 6 && parts[1][0] === 0) {
        chunks[decoder.decode(parts[0])] = decoder.decode(parts[5]);
      }
    }
    offset = dataEnd + 4;
    if (type === "IEND") break;
  }
  return chunks;
}

function readUint32(bytes, offset) {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function splitNullSeparated(bytes, maxSplits) {
  const parts = [];
  let start = 0;
  for (let i = 0; i < bytes.length && parts.length < maxSplits; i += 1) {
    if (bytes[i] === 0) {
      parts.push(bytes.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(bytes.slice(start));
  return parts;
}

function decodeCharacterCardText(value) {
  const text = String(value || "").trim();
  if (looksLikeJson(text)) return text;
  try {
    const decoded = decodeURIComponent(escape(atob(text)));
    if (looksLikeJson(decoded)) return decoded;
  } catch {
    try {
      const decoded = new TextDecoder().decode(Uint8Array.from(atob(text), (char) => char.charCodeAt(0)));
      if (looksLikeJson(decoded)) return decoded;
    } catch {
      // Fall through to the clear error below.
    }
  }
  throw new Error("PNG 角色卡数据不是可识别的 JSON");
}

function looksLikeJson(value) {
  const text = String(value || "").trim();
  return text.startsWith("{") && text.endsWith("}");
}

async function applyPersonaToAgent(persona) {
  const agent = selectedPersonaAgent();
  if (!agent) {
    showStatus("请先选择一个 OpenClaw Agent", "error");
    return;
  }
  if (!persona.soul?.trim()) {
    showStatus("这张角色卡没有 SOUL.md 内容，不能应用到当前 Agent", "error");
    return;
  }
  await withUiLock(async () => {
    const preview = await api(`/api/personas/${encodeURIComponent(persona.id)}/preview-apply-to-agent`, {
      method: "POST",
      body: { agentId: agent.id, files: ["SOUL.md"] },
      timeoutMs: 10_000,
      timeoutLabel: "预览 Agent 文件变化",
    });
    const confirmed = window.confirm(`确认把“${persona.name}”的 SOUL.md 应用到当前 Agent 吗？\n目标：${agent.name}\n\n${formatPersonaDiffPreview(preview)}\n\n这只会覆盖当前 Agent 的 SOUL.md；AGENTS.md 和 USER.md 会保留原内容。写入前会备份已有 SOUL.md。`);
    if (!confirmed) return;
    const result = await api(`/api/personas/${encodeURIComponent(persona.id)}/apply-to-agent`, {
      method: "POST",
      body: { agentId: agent.id, confirmSync: true, files: ["SOUL.md"] },
    });
    await loadPersonas();
    const syncedFiles = result.files.map((file) => file.fileName).join("、") || "无";
    showStatus(`已应用到 ${agent.name}：${syncedFiles}；AGENTS.md 和 USER.md 未改动`, result.synced ? "ok" : "info");
  }, "应用人设到 Agent 失败");
}

async function openAgentPersonaModal() {
  const agent = selectedPersonaAgent();
  if (!agent) {
    showStatus("请先选择一个 OpenClaw Agent", "error");
    return;
  }
  await withUiLock(async () => {
    const result = await api(`/api/openclaw/agents/${encodeURIComponent(agent.id)}/persona-files`, { timeoutMs: 10_000, timeoutLabel: "读取当前 Agent 人设" });
    agentPersonaForm.reset();
    agentPersonaForm.elements.soul.value = result.files["SOUL.md"] || "";
    agentPersonaForm.elements.agents.value = result.files["AGENTS.md"] || "";
    agentPersonaForm.elements.user.value = result.files["USER.md"] || "";
    updateAgentPersonaPromptButtons();
    agentPersonaDialogTitle.textContent = `编辑 ${agent.name}`;
    agentPersonaDialogSubtitle.textContent = `${agent.workspaceDir}。这里适合维护 AGENTS.md / USER.md 的工具规则和用户稳定偏好。`;
    const syncAllowed = state.config?.openClawPersonaSyncAllowed === true;
    saveAgentPersonaBtn.textContent = "保存当前内容";
    saveAgentPersonaBtn.disabled = !syncAllowed;
    agentPersonaStatus.textContent = syncAllowed
      ? "已读取当前 Agent 文件，保存会直接写回这三份文件"
      : "已读取当前 Agent 文件；同步开关关闭，当前不能写回文件";
    agentPersonaModal.hidden = false;
    agentPersonaForm.elements.soul.focus();
  }, "读取当前 Agent 人设失败", (message) => {
    agentPersonaStatus.textContent = `读取失败：${message}`;
  });
}

function closeAgentPersonaModal() {
  if (activeExpandedTextarea && agentPersonaModal.contains(activeExpandedTextarea)) closeTextEditorModal();
  agentPersonaModal.hidden = true;
  agentPersonaStatus.textContent = "";
}

function toggleAgentPersonaPrompt(fieldName, promptText, marker, fileLabel) {
  const textarea = agentPersonaForm.elements[fieldName];
  if (!textarea) return;
  if (textarea.value.includes(marker)) {
    textarea.value = removePromptBlock(textarea.value, marker);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.dispatchEvent(new Event("change", { bubbles: true }));
    updateAgentPersonaPromptButtons();
    agentPersonaStatus.textContent = `已从 ${fileLabel} 移除建议提示词。`;
    textarea.focus();
    return;
  }
  textarea.value = insertPromptAfterTitle(textarea.value, promptText);
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
  textarea.dispatchEvent(new Event("change", { bubbles: true }));
  updateAgentPersonaPromptButtons();
  agentPersonaStatus.textContent = `已添加到 ${fileLabel} 顶部，可继续编辑后保存。`;
  textarea.focus();
}

function insertPromptAfterTitle(value, promptText) {
  const trimmed = String(value || "").trimStart();
  const leading = String(value || "").slice(0, String(value || "").length - trimmed.length);
  const match = trimmed.match(/^(#[^\n]*)(?:\r?\n|$)/);
  if (!match) return `${promptText}\n\n${String(value || "").trimStart()}`.trimEnd() + "\n";
  const title = match[1];
  const rest = trimmed.slice(match[0].length).trimStart();
  return `${leading}${title}\n\n${promptText}${rest ? `\n\n${rest}` : ""}\n`;
}

function removePromptBlock(value, marker) {
  const source = String(value || "");
  const start = source.indexOf(marker);
  if (start < 0) return source;
  let end = source.indexOf("\n## ", start + marker.length);
  if (end < 0) end = source.length;
  const before = source.slice(0, start).trimEnd();
  const after = source.slice(end).trimStart();
  return `${before}${before && after ? "\n\n" : ""}${after}`.trimEnd() + (before || after ? "\n" : "");
}

function updateAgentPersonaPromptButtons() {
  updatePromptButton(appendAgentsPriorityPromptBtn, agentPersonaForm.elements.agents.value.includes("## 人设优先级与工具边界"));
  updatePromptButton(appendUserPriorityPromptBtn, agentPersonaForm.elements.user.value.includes("## 人设与用户偏好优先级"));
}

function updatePromptButton(button, active) {
  button.classList.toggle("isActive", active);
  button.setAttribute("aria-pressed", active ? "true" : "false");
}

async function submitAgentPersona(event) {
  event.preventDefault();
  const agent = selectedPersonaAgent();
  if (!agent) {
    showStatus("请先选择一个 OpenClaw Agent", "error");
    return;
  }
  const form = new FormData(agentPersonaForm);
  const payload = {
    soul: String(form.get("soul") || ""),
    agents: String(form.get("agents") || ""),
    user: String(form.get("user") || ""),
  };
  const syncAllowed = state.config?.openClawPersonaSyncAllowed === true;
  if (!syncAllowed) {
    agentPersonaStatus.textContent = "保存失败：同步开关关闭，请用允许 OpenClaw 人设同步的服务启动。";
    showStatus("当前服务未允许写回 OpenClaw Agent 文件", "error");
    return;
  }
  await withUiLock(async () => {
    const preview = await api(`/api/openclaw/agents/${encodeURIComponent(agent.id)}/persona-files-preview`, {
      method: "POST",
      body: payload,
      timeoutMs: 10_000,
      timeoutLabel: "预览 Agent 文件变化",
    });
    const confirmed = window.confirm(`确认保存到当前 Agent 吗？\n目标：${agent.name}\n\n${formatPersonaDiffPreview(preview)}\n\n这会把弹窗里的 SOUL.md、AGENTS.md、USER.md 全部写回当前 Agent。写入前会备份已有文件。`);
    if (!confirmed) return;
    agentPersonaStatus.textContent = "保存中";
    const result = await api(`/api/openclaw/agents/${encodeURIComponent(agent.id)}/persona-files`, {
      method: "POST",
      body: { ...payload, confirmSync: true, saveSnapshot: false },
      timeoutMs: 15_000,
      timeoutLabel: "保存当前 Agent 文件",
    });
    await loadPersonas();
    closeAgentPersonaModal();
    const syncedFiles = result.files?.map((file) => file.fileName).join("、") || "无";
    showStatus(`已保存到 ${agent.name}：${syncedFiles}`, "ok");
  }, "保存当前 Agent 人设失败", (message) => {
    agentPersonaStatus.textContent = `保存失败：${message}`;
  });
}

function formatPersonaDiffPreview(preview) {
  const files = Array.isArray(preview?.files) ? preview.files : [];
  if (!files.length) return "没有可写入的文件。";
  return files.map((file) => {
    const status = file.changed
      ? `${personaDiffActionLabel(file.action)}，+${file.addedLines || 0} / -${file.removedLines || 0} 行`
      : "无变化";
    const lines = Array.isArray(file.previewLines) && file.previewLines.length
      ? `\n${file.previewLines.slice(0, 6).join("\n")}`
      : "";
    return `${file.fileName}：${status}${lines}`;
  }).join("\n\n");
}

function personaDiffActionLabel(action) {
  if (action === "create") return "将创建";
  if (action === "update") return "将更新";
  return "将保持不变";
}

async function deletePersona(persona) {
  if (!window.confirm(`确定删除角色卡“${persona.name}”吗？不会删除 OpenClaw Agent 文件。`)) return;
  await withUiLock(async () => {
    await api(`/api/personas/${encodeURIComponent(persona.id)}/delete`, {
      method: "POST",
      body: { confirmDelete: true },
    });
    personaExport.hidden = true;
    personaExport.innerHTML = "";
    await loadPersonas();
    showStatus("角色卡已删除", "ok");
  }, "删除角色卡失败");
}

function renderTasks() {
  const tasks = filteredTasks();
  taskCount.textContent = tasks.length === state.tasks.length
    ? `${state.tasks.length} 个任务`
    : `${tasks.length}/${state.tasks.length} 个任务`;
  summary.textContent = summarizeTasks(state.tasks);
  renderAiReviewPanel();
  updateNavSummary();

  if (!state.tasks.length) {
    taskList.innerHTML = '<div class="empty">暂无任务</div>';
    return;
  }

  if (!tasks.length) {
    taskList.innerHTML = '<div class="empty">当前筛选下没有任务</div>';
    return;
  }

  taskList.replaceChildren(...tasks.map((task) => renderTask(task)));
}

function filteredTasks() {
  if (state.taskProfileFilter === "production") return state.tasks.filter((task) => (task.profile || "test") === "production");
  if (state.taskProfileFilter === "test") return state.tasks.filter((task) => (task.profile || "test") === "test");
  return state.tasks;
}

function renderTask(task) {
  const item = document.createElement("article");
  const isRunning = state.runningTaskIds.has(task.id);
  item.className = [
    "taskItem",
    task.id === state.selectedTaskId ? "selected" : "",
    isRunning ? "running" : "",
  ].filter(Boolean).join(" ");

  const enabledClass = task.enabled ? "on" : "off";
  const enabledText = isRunning ? "检查中" : task.enabled ? "运行中" : "已暂停";
  const profile = task.profile || "test";
  const source = sourceLabel(task.source.type);
  const target = describeTaskMonitors(task);
  const keywords = monitorKeywordsSummary(task);
  const monitorState = monitorStateSummary(task);
  const hasAi = hasTaskAiReview(task);

  item.innerHTML = `
    <div class="taskHeaderRow">
      <div class="taskTitleBlock">
        <div class="taskTitleLine">
          <strong class="taskTitleName">${escapeHtml(task.name)}</strong>
          <span class="tagPill sourcePill" data-source="${escapeHtml(task.source?.type || "")}">${escapeHtml(source)}</span>
          <span class="tagPill profilePill ${profile === "production" ? "prod" : "test"}">${escapeHtml(taskProfileLabel(profile))}</span>
        </div>
        <div class="taskSubtitle">
          <span>${escapeHtml(target)}</span>
          ${keywords && keywords !== "各监控项全部新内容" ? `<span class="filterKeyword">筛选: ${escapeHtml(keywords)}</span>` : ""}
        </div>
        <div class="taskMonitorState ${monitorState.level}">
          <span>监控项状态</span>
          <strong>${escapeHtml(monitorState.text)}</strong>
        </div>
      </div>
      <div class="taskStatusBadgeWrap">
        <span class="badge ${enabledClass}">${enabledText}</span>
      </div>
    </div>

    <div class="taskMetricsGrid">
      <div class="metricBox">
        <span class="metricLabel">已处理</span>
        <strong class="metricValue">${task.status.seenCount}</strong>
      </div>
      <div class="metricBox ${task.status.pendingOutboxCount > 0 ? "hasPending" : ""}">
        <span class="metricLabel">待通知</span>
        <strong class="metricValue">${task.status.pendingOutboxCount}</strong>
      </div>
      <div class="metricBox">
        <span class="metricLabel">提醒通道</span>
        <strong class="metricValue textVal">${escapeHtml(notificationLabel(task.notification.channel))}</strong>
      </div>
      <div class="metricBox">
        <span class="metricLabel">AI 审核</span>
        <strong class="metricValue textVal">${hasAi ? "开启" : "未开启"}</strong>
      </div>
    </div>

    <div class="taskFooterRow">
      <div class="taskFooterMeta">
        <span>检查间隔: <strong>${Math.round(task.schedule.intervalMs / 60000)} 分钟</strong></span>
        <span>最近结果: <strong>${escapeHtml(runStatusLabel(task.status.lastRunStatus))}</strong></span>
        <span>上次检查: <strong>${escapeHtml(formatDateTimeShort(task.status.lastRunAt) || "未运行")}</strong></span>
      </div>
    </div>

    <div class="taskActionsGroup">
      <div class="primaryActions">
        <button type="button" class="btnPrimary" data-action="run" ${isRunning ? "disabled" : ""}>${isRunning ? "检查中..." : "运行一次"}</button>
        <button type="button" class="secondary" data-action="detail">查看详情</button>
        <button type="button" class="secondary" data-action="edit">编辑</button>
      </div>
      <div class="secondaryActions">
        <button type="button" class="${task.enabled ? "warning" : "secondary"}" data-action="${task.enabled ? "pause" : "resume"}">${task.enabled ? "暂停" : "恢复"}</button>
        <button type="button" class="secondary mutedAction" data-action="clear">清理待通知</button>
        <button type="button" class="warning dangerAction" data-action="delete">删除</button>
      </div>
    </div>
  `;

  item.querySelector('[data-action="run"]').addEventListener("click", () => runTask(task.id));
  item.querySelector('[data-action="detail"]').addEventListener("click", () => selectTask(task.id));
  item.querySelector('[data-action="edit"]').addEventListener("click", () => fillForm(task));
  item.querySelector('[data-action="clear"]').addEventListener("click", () => clearTaskOutbox(task));
  item.querySelector(`[data-action="${task.enabled ? "pause" : "resume"}"]`).addEventListener("click", () => toggleTask(task));
  item.querySelector('[data-action="delete"]').addEventListener("click", () => deleteTask(task));

  return item;
}

function renderAiReviewPanel() {
  const runningCount = state.aiReviewTasks.filter((reviewTask) => reviewTask.enabled !== false).length;
  const managedTaskIds = new Set(state.aiReviewTasks.flatMap((reviewTask) => reviewTask.taskIds || []));
  const pendingCount = state.tasks
    .filter((task) => managedTaskIds.has(task.id))
    .reduce((sum, task) => sum + (task.status?.reviewPendingCount || 0), 0);

  navAiReviewCount.textContent = String(pendingCount || state.aiReviewTasks.length);
  aiReviewTitle.textContent = `共 ${state.aiReviewTasks.length} 个审核任务，运行中 ${runningCount} 个，待审核 ${pendingCount} 条`;
  aiReviewSummary.innerHTML = `
    <div><span>审核任务</span><strong>${state.aiReviewTasks.length}</strong></div>
    <div><span>运行中</span><strong>${runningCount}</strong></div>
    <div><span>待审核</span><strong>${pendingCount}</strong></div>
  `;

  if (!state.aiReviewTasks.length) {
    aiReviewPanel.innerHTML = '<div class="empty">还没有 AI 审核任务。点击“添加 AI 审核任务”，选择要审核的监控任务和使用的模型。</div>';
    return;
  }

  const reviewTaskNodes = state.aiReviewTasks.map((reviewTask) => {
    const node = document.createElement("article");
    node.className = "aiReviewCard";
    const tasks = (reviewTask.taskIds || []).map((taskId) => state.tasks.find((task) => task.id === taskId)).filter(Boolean);
    const taskNames = tasks.map((task) => task.name);
    const taskPills = taskNames.length
      ? `${taskNames.slice(0, 4).map((name) => `<span>${escapeHtml(name)}</span>`).join("")}${taskNames.length > 4 ? `<span>+${taskNames.length - 4}</span>` : ""}`
      : '<span>未选择监控任务</span>';
    const budgetText = `每轮 ${aiReviewMaxItemsLabel(reviewTask)}，每日 ${aiReviewDailyLimitLabel(reviewTask)}，每月 ${aiReviewMonthlyLimitLabel(reviewTask)}`;
    node.innerHTML = `
      <div class="aiReviewCardMain">
        <div class="taskTitle">
          <strong>${escapeHtml(reviewTask.name)}</strong>
        </div>
        <div class="modelPills">${taskPills}</div>
        <span class="helpText">${escapeHtml(budgetText)}</span>
      </div>
      <div class="aiReviewCardActions">
        <button type="button" data-action="review">运行一次</button>
        <button type="button" class="secondary" data-action="toggle">${reviewTask.enabled === false ? "启用" : "暂停"}</button>
        <button type="button" class="secondary" data-action="edit">编辑</button>
        <button type="button" class="warning" data-action="delete">删除</button>
      </div>
    `;
    node.querySelector('[data-action="edit"]').addEventListener("click", () => openAiReviewTaskModal(reviewTask));
    node.querySelector('[data-action="review"]').addEventListener("click", () => runAiReviewTask(reviewTask.id));
    node.querySelector('[data-action="toggle"]').addEventListener("click", () => toggleAiReviewTask(reviewTask));
    node.querySelector('[data-action="delete"]').addEventListener("click", () => deleteAiReviewTask(reviewTask));
    return node;
  });

  aiReviewPanel.replaceChildren(...reviewTaskNodes);
}

function renderAiReviewTaskChoices(selectedIds = selectedAiReviewTaskIdsFromForm()) {
  if (!aiReviewTaskChoices) return;
  if (!state.tasks.length) {
    aiReviewTaskChoices.innerHTML = '<div class="empty">还没有可选择的监控任务。</div>';
    renderAiReviewSelectedTasks([]);
    return;
  }
  aiReviewTaskChoices.replaceChildren(...state.tasks.map((task) => {
    const label = document.createElement("label");
    label.className = "check";
    label.innerHTML = `
      <input type="checkbox" value="${escapeAttribute(task.id)}" ${selectedIds.includes(task.id) ? "checked" : ""} />
      ${escapeHtml(task.name)}
    `;
    label.querySelector("input").addEventListener("change", () => renderAiReviewSelectedTasks());
    return label;
  }));
  renderAiReviewSelectedTasks(selectedIds);
}

function selectedAiReviewTaskIdsFromForm() {
  return [...(aiReviewTaskChoices?.querySelectorAll('input[type="checkbox"]:checked') || [])].map((input) => input.value);
}

function renderAiReviewSelectedTasks(selectedIds = selectedAiReviewTaskIdsFromForm()) {
  const selectedTasks = selectedIds
    .map((taskId) => state.tasks.find((task) => task.id === taskId))
    .filter(Boolean);
  if (aiReviewTaskDropdownSummary) {
    aiReviewTaskDropdownSummary.textContent = selectedTasks.length
      ? `已选择 ${selectedTasks.length} 个监控任务`
      : "选择监控任务";
  }
  if (!aiReviewSelectedTasks) return;
  if (!selectedTasks.length) {
    aiReviewSelectedTasks.innerHTML = '<span>尚未选择监控任务</span>';
    return;
  }
  aiReviewSelectedTasks.replaceChildren(...selectedTasks.map((task) => {
    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = "selectedPill";
    pill.textContent = `${task.name} ×`;
    pill.addEventListener("click", () => {
      const checkbox = aiReviewTaskChoices.querySelector(`input[value="${cssEscape(task.id)}"]`);
      if (checkbox) checkbox.checked = false;
      renderAiReviewSelectedTasks();
    });
    return pill;
  }));
}

function fillAiReviewTaskForm(reviewTask) {
  aiReviewDialogTitle.textContent = "编辑 AI 审核任务";
  aiReviewTaskForm.elements.id.value = reviewTask.id;
  aiReviewTaskForm.elements.name.value = reviewTask.name || "";
  aiReviewTaskForm.elements.provider.value = reviewTask.provider || "openclaw_default";
  aiReviewTaskForm.elements.modelConfigId.value = reviewTask.modelConfigId || "";
  aiReviewTaskForm.elements.mode.value = reviewTask.mode || "balanced";
  aiReviewTaskForm.elements.intervalMinutes.value = String(Math.max(1, Math.round((reviewTask.intervalMs || 300_000) / 60000)));
  aiReviewTaskForm.elements.maxItemsPerRun.value = String(reviewTask.maxItemsPerRun ?? 10);
  aiReviewTaskForm.elements.maxItemsPerDay.value = String(reviewTask.maxItemsPerDay ?? 50);
  aiReviewTaskForm.elements.maxItemsPerMonth.value = String(reviewTask.maxItemsPerMonth ?? 1000);
  aiReviewTaskForm.elements.instructions.value = reviewTask.instructions || defaultAiReviewInstructions;
  renderAiReviewTaskChoices(reviewTask.taskIds || []);
  updateAiReviewModelUi(reviewTask.model || "", reviewTask.modelConfigId || "");
  aiReviewTaskStatus.textContent = `正在编辑：${reviewTask.id}`;
  aiReviewTaskModal.hidden = false;
  aiReviewTaskForm.elements.name.focus();
}

function resetMonitorDraftsForSource() {
  state.monitorDrafts = [emptyMonitorDraft()];
  renderMonitorDrafts();
}

function addMonitorDraft(draft = emptyMonitorDraft()) {
  state.monitorDrafts.push(draft);
  renderMonitorDrafts();
}

function emptyMonitorDraft() {
  const type = defaultMonitorTypeForSource(sourceSelect.value);
  return {
    uiType: type,
    targets: "",
    matchMode: "all",
    keywords: "",
    noteDetail: true,
    noteComments: true,
  };
}

function renderMonitorDrafts() {
  if (!monitorList) return;
  if (!state.monitorDrafts.length) state.monitorDrafts = [emptyMonitorDraft()];
  monitorList.replaceChildren(...state.monitorDrafts.map((draft, index) => renderMonitorDraft(draft, index)));
  targetHelp.textContent = sourceSelect.value === "agent-reach:xiaohongshu"
    ? "小红书支持在一个任务里组合关键词、话题、博主主页和指定笔记；每张卡片的目标可按逗号或换行填写多个。"
    : "当前平台会把每张卡片展开为一个或多个监控目标。";
  updateTaskSavePreview();
}

function renderMonitorDraft(draft, index) {
  const item = document.createElement("article");
  item.className = "monitorItem";
  const typeOptions = monitorUiTypesForSource(sourceSelect.value);
  const selectedType = typeOptions.some((option) => option.value === draft.uiType) ? draft.uiType : typeOptions[0]?.value;
  const typeConfig = typeOptions.find((option) => option.value === selectedType) || typeOptions[0];
  const matchMode = draft.matchMode || (draft.keywords ? "filtered" : "all");
  const filterVisible = matchMode === "filtered";
  item.innerHTML = `
    <div class="monitorItemHead">
      <strong>监控项 ${index + 1}</strong>
      <div class="sectionActions">
        <button type="button" class="secondary" data-action="remove" ${state.monitorDrafts.length <= 1 ? "disabled" : ""}>删除</button>
      </div>
    </div>
    <div class="grid2">
      <label>
        监控类型
        <select data-field="uiType">
          ${typeOptions.map((option) => `<option value="${escapeHtml(option.value)}" ${option.value === selectedType ? "selected" : ""}>${escapeHtml(option.label)}</option>`).join("")}
        </select>
      </label>
      <label>
        通知范围
        <select data-field="matchMode">
          <option value="all" ${matchMode === "all" ? "selected" : ""}>直接通知：目标有新内容就通知</option>
          <option value="filtered" ${matchMode === "filtered" ? "selected" : ""}>细分筛选：再按关键词过滤</option>
        </select>
      </label>
    </div>
    <label>
      ${escapeHtml(typeConfig.targetLabel)}
      <textarea data-field="targets" rows="3" placeholder="${escapeHtml(typeConfig.placeholder)}">${escapeHtml(draft.targets || "")}</textarea>
      <span class="helpText">${escapeHtml(typeConfig.help)}</span>
    </label>
    <label data-filter-wrap ${filterVisible ? "" : "hidden"}>
      细分筛选关键词
      <textarea data-field="keywords" rows="2" placeholder="例如 柔造码, 福利, 抽奖">${escapeHtml(draft.keywords || "")}</textarea>
      <span class="helpText">${escapeHtml(typeConfig.filterHelp)}</span>
    </label>
    <div class="noteOptions" ${selectedType === "note_bundle" ? "" : "hidden"}>
      <label class="check"><input data-field="noteDetail" type="checkbox" ${draft.noteDetail === false ? "" : "checked"} />监控笔记正文/标题更新</label>
      <label class="check"><input data-field="noteComments" type="checkbox" ${draft.noteComments === false ? "" : "checked"} />监控笔记评论区更新</label>
    </div>
  `;

  item.querySelector('[data-field="uiType"]').addEventListener("change", (event) => {
    state.monitorDrafts[index] = { ...draftFromNode(item, draft), uiType: event.target.value };
    renderMonitorDrafts();
  });
  item.querySelector('[data-field="matchMode"]').addEventListener("change", (event) => {
    if (event.target.value === "all") item.querySelector('[data-field="keywords"]').value = "";
    state.monitorDrafts[index] = draftFromNode(item, state.monitorDrafts[index]);
    renderMonitorDrafts();
  });
  item.querySelectorAll("input, textarea").forEach((field) => {
    field.addEventListener("input", () => {
      state.monitorDrafts[index] = draftFromNode(item, state.monitorDrafts[index]);
      updateTaskSavePreview();
    });
    field.addEventListener("change", () => {
      state.monitorDrafts[index] = draftFromNode(item, state.monitorDrafts[index]);
      updateTaskSavePreview();
    });
  });
  item.querySelector('[data-action="remove"]').addEventListener("click", () => {
    state.monitorDrafts.splice(index, 1);
    renderMonitorDrafts();
  });
  return item;
}

function draftFromNode(node, previous) {
  return {
    ...previous,
    uiType: node.querySelector('[data-field="uiType"]').value,
    targets: node.querySelector('[data-field="targets"]').value,
    matchMode: node.querySelector('[data-field="matchMode"]').value,
    keywords: node.querySelector('[data-field="matchMode"]').value === "filtered"
      ? node.querySelector('[data-field="keywords"]').value
      : "",
    noteDetail: node.querySelector('[data-field="noteDetail"]')?.checked ?? true,
    noteComments: node.querySelector('[data-field="noteComments"]')?.checked ?? true,
  };
}

function collectMonitorDrafts(sourceType) {
  const monitors = [];
  for (const draft of state.monitorDrafts) {
    const keywords = draft.matchMode === "filtered" ? splitKeywords(draft.keywords || "") : [];
    for (const rawTarget of splitMonitorTargets(draft.targets)) {
      const built = buildMonitorTargets(sourceType, draft, rawTarget);
      for (const target of built) {
        monitors.push({
          id: monitorDraftId(sourceType, target, monitors.length),
          type: sourceType,
          target,
          label: monitorLabel(sourceType, draft.uiType, rawTarget),
          filters: { keywords },
          scan: { body: true, comments: draft.uiType === "note_bundle" },
        });
      }
    }
  }
  if (!monitors.length) throw new Error("请至少填写一个监控项目标");
  return monitors;
}

function updateTaskSavePreview() {
  if (!taskSavePreview) return;
  const sourceType = sourceSelect.value || taskForm.elements.sourceType?.value || "";
  const lines = [];
  let monitors = [];
  let error = "";
  try {
    monitors = sourceType ? collectMonitorDrafts(sourceType) : [];
  } catch (previewError) {
    error = errorMessage(previewError);
  }

  const notification = previewNotificationFromForm();
  const editingTask = state.editingTaskId ? state.tasks.find((task) => task.id === state.editingTaskId) : null;
  const enabled = taskForm.elements.enabled.checked;
  const mode = state.editingTaskId ? "保存后会更新当前任务" : "保存后会创建新任务";
  const baselineText = state.editingTaskId
    ? "已有监控项保留当前初始记录；新增监控项首次运行只记住已有内容"
    : "首次运行只记住已有内容，不会把历史内容立刻通知出去";

  lines.push({ label: "操作", value: mode });
  lines.push({ label: "状态", value: enabled ? "保存后启用" : "保存后暂停" });
  lines.push({ label: "平台", value: sourceType ? sourceLabel(sourceType) : "未选择" });
  lines.push({ label: "监控项", value: error ? error : `${monitors.length} 项${monitorPreviewSuffix(monitors)}`, warn: Boolean(error) });
  lines.push({ label: "首次运行", value: baselineText });
  lines.push({ label: "通知方式", value: notificationLabel(notification.channel) });
  if (notification.channel === "weixin") {
    lines.push({ label: "微信目标", value: notification.target || "保存时需填写", warn: !notification.target });
    lines.push({ label: "单条消息", value: notificationDeliveryModeLabel(notification.deliveryMode) });
  }
  lines.push({ label: "发送节奏", value: notificationBatchLabel(notification) });
  lines.push({ label: "AI 策略", value: previewAiLabel() });
  if (editingTask) lines.push({ label: "正在编辑", value: editingTask.name });

  taskSavePreview.innerHTML = `
    <div class="previewGrid">
      ${lines.map((line) => `
        <div class="previewRow ${line.warn ? "warn" : ""}">
          <span>${escapeHtml(line.label)}</span>
          <strong>${escapeHtml(line.value)}</strong>
        </div>
      `).join("")}
    </div>
  `;
}

function monitorPreviewSuffix(monitors) {
  if (!monitors.length) return "";
  const filtered = monitors.filter((monitor) => monitor.filters?.keywords?.length).length;
  const all = monitors.length - filtered;
  const parts = [];
  if (all) parts.push(`${all} 项直接通知新内容`);
  if (filtered) parts.push(`${filtered} 项按关键词过滤`);
  return parts.length ? `；${parts.join("，")}` : "";
}

function previewNotificationFromForm() {
  const batchMode = taskForm.elements.notificationBatchMode.value || "immediate";
  const batch = batchMode === "count"
    ? { mode: "count", count: Math.max(1, Number(taskForm.elements.notificationBatchCount.value || 1)) }
    : batchMode === "time_window"
      ? { mode: "time_window", windowMs: Math.max(1, Number(taskForm.elements.notificationBatchWindowMinutes.value || 1)) * 60_000 }
      : { mode: "immediate" };
  return {
    channel: taskForm.elements.notificationChannel.value || "noop",
    target: taskForm.elements.notificationTarget.value || undefined,
    deliveryMode: taskForm.elements.notificationDeliveryMode.value || "single",
    messageBatch: batch,
  };
}

function previewAiLabel() {
  const strategy = taskForm.elements.aiStrategy?.value || "rules_only";
  const reviewEnabled = taskForm.elements.aiReviewEnabled?.checked === true;
  if (reviewEnabled && strategy === "ai_on_new_item") return "每条新内容都让 AI 判断，审核通过后通知";
  if (reviewEnabled) return `${aiStrategyLabel(strategy)}，审核通过后通知`;
  return aiStrategyLabel(strategy);
}

function splitMonitorTargets(value) {
  return String(value || "")
    .split(/[\n,，]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function buildMonitorTargets(sourceType, draft, rawTarget) {
  if (sourceType !== "agent-reach:xiaohongshu") {
    const targetType = (sourceCatalog[sourceType]?.targetTypes ?? [])[0];
    return [`${targetType?.prefix || ""}${rawTarget}`];
  }
  const cleaned = rawTarget.replace(/^#+/, "").trim();
  switch (draft.uiType) {
    case "topic":
      return [`topic:${cleaned}`];
    case "user":
      return [`user:${rawTarget}`];
    case "note_bundle": {
      const targets = [];
      if (draft.noteDetail !== false) targets.push(`note:${rawTarget}`);
      if (draft.noteComments !== false) targets.push(`comments:${rawTarget}`);
      return targets.length ? targets : [`note:${rawTarget}`];
    }
    case "search":
    default:
      return [`search:${rawTarget}`];
  }
}

function monitorDraftId(sourceType, target, index) {
  return `${sourceType.replace(/[^a-z0-9]+/gi, "-")}-${index + 1}-${simpleHash(target)}`;
}

function simpleHash(value) {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  return hash.toString(16);
}

function monitorUiTypesForSource(sourceType) {
  if (sourceType === "agent-reach:xiaohongshu") {
    return [
      {
        value: "search",
        label: "关键词搜索",
        targetLabel: "搜索关键词",
        placeholder: "每行一个，例如：\n柔造码\n福利码",
        help: "定期搜索这些关键词，发现新笔记后按通知范围处理。",
        filterHelp: "在搜索结果里继续看标题、正文、话题、作者名和链接；只有再命中这里的词才通知。",
      },
      {
        value: "user",
        label: "博主主页",
        targetLabel: "博主 ID 或主页链接",
        placeholder: "每行一个，例如：\n1588594112",
        help: "监控这些博主的新笔记，可选择全部通知或再按关键词筛选。",
        filterHelp: "只在这些博主发的新笔记里看标题、正文、话题和链接；不用再筛作者。",
      },
      {
        value: "topic",
        label: "话题",
        targetLabel: "话题",
        placeholder: "每行一个，例如：\n#柔造码\n福利",
        help: "监控话题下的新笔记，可选择全部通知或再按关键词筛选。",
        filterHelp: "只在这些话题下的新笔记里看标题、正文、作者名和链接；适合从话题里再挑特定内容。",
      },
      {
        value: "note_bundle",
        label: "指定笔记",
        targetLabel: "笔记 ID",
        placeholder: "每行一个 24 位笔记 ID",
        help: "适合福利预告笔记：可同时看笔记更新和评论区更新。",
        filterHelp: "只在指定笔记的正文更新或评论内容里筛选；适合只等某个码、口令或博主补充评论。",
      },
    ];
  }
  const types = sourceCatalog[sourceType]?.targetTypes ?? [{ value: "target", label: "目标", placeholder: "每行一个目标", help: "填写这个来源需要监控的目标。" }];
  return types.map((type) => ({
    value: type.value,
    label: type.label,
    targetLabel: type.label,
    placeholder: type.placeholder || "每行一个目标",
    help: type.help || "填写这个来源需要监控的目标。",
    filterHelp: type.filterHelp || "只在该监控项读取到的新内容里按关键词二次过滤。",
  }));
}

function defaultMonitorTypeForSource(sourceType) {
  return monitorUiTypesForSource(sourceType)[0]?.value || "target";
}

function monitorLabel(sourceType, uiType, target) {
  const type = monitorUiTypesForSource(sourceType).find((item) => item.value === uiType);
  return `${type?.label || "监控项"}：${target}`;
}

function monitorDraftsFromTask(task) {
  const monitors = task.monitors?.length
    ? task.monitors
    : [{ target: task.source.target, filters: task.filters, scan: task.scan }];
  const drafts = [];
  for (const monitor of monitors) {
    const draft = draftFromMonitor(task.source.type, monitor);
    const key = draft.uiType === "note_bundle"
      ? `${draft.uiType}\n${draft.keywords}\n${draft.targets}`
      : `${draft.uiType}\n${draft.keywords}`;
    const existing = drafts.find((item) => item.key === key);
    if (existing) {
      if (draft.uiType === "note_bundle") {
        existing.noteDetail ||= draft.noteDetail;
        existing.noteComments ||= draft.noteComments;
      } else {
        existing.targets.push(draft.targets);
      }
    } else {
      drafts.push({ key, ...draft, targets: [draft.targets] });
    }
  }
  return drafts.map(({ key: _key, targets, ...draft }) => ({
    ...draft,
    targets: targets.join("\n"),
  }));
}

function draftFromMonitor(sourceType, monitor) {
  const parsed = parseMonitorTarget(sourceType, monitor.target);
  return {
    uiType: parsed.uiType,
    targets: parsed.target,
    matchMode: monitor.filters?.keywords?.length ? "filtered" : "all",
    keywords: (monitor.filters?.keywords ?? []).join(", "),
    noteDetail: parsed.uiType !== "note_bundle" || parsed.kind === "note",
    noteComments: parsed.uiType !== "note_bundle" || parsed.kind === "comments",
  };
}

function parseMonitorTarget(sourceType, target) {
  if (sourceType === "agent-reach:xiaohongshu") {
    if (target.startsWith("topic:")) return { uiType: "topic", kind: "topic", target: target.slice("topic:".length) };
    if (target.startsWith("user:")) return { uiType: "user", kind: "user", target: target.slice("user:".length) };
    if (target.startsWith("note:")) return { uiType: "note_bundle", kind: "note", target: target.slice("note:".length) };
    if (target.startsWith("comments:")) return { uiType: "note_bundle", kind: "comments", target: target.slice("comments:".length) };
    if (target.startsWith("search:")) return { uiType: "search", kind: "search", target: target.slice("search:".length) };
  }
  return { uiType: inferTargetType(sourceType, target), kind: "target", target: stripTargetPrefix(sourceType, target) };
}

async function selectTask(taskId) {
  await openTaskView(taskId, "detail");
}

async function openTaskView(taskId, tab) {
  state.selectedTaskId = taskId;
  state.notificationPreview = null;
  renderNotificationPreview(null);
  renderTasks();
  renderTaskDetail(selectedTask());
  await loadOutbox(taskId);
  await loadRuns(taskId);
  await loadNotificationHistory(taskId);
  setActiveTaskTab(tab);
  setActiveView("task-workspace");
  updateNavSummary();
}

function fillForm(task) {
  state.editingTaskId = task.id;
  taskForm.elements.name.value = task.name;
  taskForm.elements.profile.value = task.profile || "production";
  taskForm.elements.sourceType.value = task.source.type;
  updateTargetTypeOptions(inferTargetType(task.source.type, task.source.target));
  taskForm.elements.target.value = stripTargetPrefix(task.source.type, task.source.target);
  state.monitorDrafts = monitorDraftsFromTask(task);
  renderMonitorDrafts();
  taskForm.elements.notificationChannel.value = task.notification.channel || "noop";
  taskForm.elements.notificationTarget.value = task.notification.target || "";
  taskForm.elements.notificationTemplate.value = task.notification.template || "";
  taskForm.elements.notificationDeliveryMode.value = task.notification.deliveryMode || "single";
  state.notificationMessageParts = notificationPartsFromTemplate(task.notification.template || "");
  renderNotificationParts();
  taskForm.elements.notificationBatchMode.value = task.notification.messageBatch?.mode || "immediate";
  taskForm.elements.notificationBatchCount.value = String(task.notification.messageBatch?.count || 3);
  taskForm.elements.notificationBatchWindowMinutes.value = String(Math.max(1, Math.round((task.notification.messageBatch?.windowMs || 10 * 60_000) / 60000)));
  taskForm.elements.quietHoursEnabled.checked = task.notification.quietHours?.enabled === true;
  taskForm.elements.quietHoursStart.value = task.notification.quietHours?.start || "22:00";
  taskForm.elements.quietHoursEnd.value = task.notification.quietHours?.end || "08:00";
  taskForm.elements.maxNotificationsPerHour.value = String(task.notification.rateLimit?.maxPerHour || 0);
  taskForm.elements.notificationRetryDelayMinutes.value = String(Math.max(0, Math.round((task.notification.retryDelayMs || 0) / 60000)));
  taskForm.elements.notificationMaxAttempts.value = String(task.notification.maxAttempts ?? 3);
  taskForm.elements.intervalMinutes.value = String(Math.max(1, Math.round(task.schedule.intervalMs / 60000)));
  setOptionalFormValue(taskForm, "aiStrategy", task.ai.strategy);
  setOptionalFormChecked(taskForm, "aiReviewEnabled", task.ai.review?.enabled === true);
  setOptionalFormValue(taskForm, "aiReviewIntervalMinutes", String(Math.max(1, Math.round((task.ai.review?.intervalMs ?? 300_000) / 60000))));
  setOptionalFormValue(taskForm, "aiReviewMaxItemsPerRun", String(task.ai.review?.maxItemsPerRun ?? 10));
  setOptionalFormValue(taskForm, "aiReviewMaxItemsPerDay", String(task.ai.review?.maxItemsPerDay ?? 50));
  setOptionalFormValue(taskForm, "aiReviewMaxItemsPerMonth", String(task.ai.review?.maxItemsPerMonth ?? 1000));
  setOptionalFormValue(taskForm, "aiReviewMode", task.ai.review?.mode || "balanced");
  setOptionalFormValue(taskForm, "aiReviewOnError", task.ai.review?.onError || "hold");
  setOptionalFormValue(taskForm, "aiReviewInstructions", task.ai.review?.instructions || "");
  taskForm.elements.enabled.checked = task.enabled;
  updateNotificationUi();
  updateNotificationTemplateUi();
  updateNotificationBatchUi();
  setTaskFormMode("edit", task);
  updateTaskSavePreview();
  formStatus.textContent = `正在编辑：${task.id}`;
  setActiveView("task-form");
}

function clearForm() {
  state.editingTaskId = null;
  taskForm.reset();
  taskForm.elements.enabled.checked = true;
  taskForm.elements.profile.value = "production";
  taskForm.elements.notificationChannel.value = "noop";
  taskForm.elements.notificationTemplate.value = "";
  taskForm.elements.notificationDeliveryMode.value = "single";
  state.notificationMessageParts = ["{author}", "{url}", "{extractedCode}"];
  renderNotificationParts();
  taskForm.elements.notificationBatchMode.value = "immediate";
  taskForm.elements.notificationBatchCount.value = "3";
  taskForm.elements.notificationBatchWindowMinutes.value = "10";
  taskForm.elements.quietHoursEnabled.checked = false;
  taskForm.elements.quietHoursStart.value = "22:00";
  taskForm.elements.quietHoursEnd.value = "08:00";
  taskForm.elements.maxNotificationsPerHour.value = "0";
  taskForm.elements.notificationRetryDelayMinutes.value = "0";
  taskForm.elements.notificationMaxAttempts.value = "3";
  taskForm.elements.intervalMinutes.value = "5";
  state.monitorDrafts = [emptyMonitorDraft()];
  renderMonitorDrafts();
  setOptionalFormChecked(taskForm, "aiReviewEnabled", false);
  setOptionalFormValue(taskForm, "aiReviewIntervalMinutes", "5");
  setOptionalFormValue(taskForm, "aiReviewMaxItemsPerRun", "10");
  setOptionalFormValue(taskForm, "aiReviewMaxItemsPerDay", "50");
  setOptionalFormValue(taskForm, "aiReviewMaxItemsPerMonth", "1000");
  setOptionalFormValue(taskForm, "aiReviewMode", "balanced");
  setOptionalFormValue(taskForm, "aiReviewOnError", "hold");
  setOptionalFormValue(taskForm, "aiReviewInstructions", "");
  updateTargetTypeOptions();
  updateNotificationUi();
  updateNotificationTemplateUi();
  updateNotificationBatchUi();
  setTaskFormMode("create");
  updateTaskSavePreview();
  formStatus.textContent = "";
  setActiveView("task-form");
}

function setOptionalFormValue(form, name, value) {
  const field = form.elements[name];
  if (field) field.value = value ?? "";
}

function setOptionalFormChecked(form, name, checked) {
  const field = form.elements[name];
  if (field) field.checked = checked === true;
}

function setTaskFormMode(mode, task) {
  const editing = mode === "edit";
  taskFormTitle.textContent = editing ? "编辑任务" : "新建监控";
  taskFormSubtitle.textContent = editing
    ? `正在修改：${task?.name || state.editingTaskId}`
    : "创建一个新的长期监控任务";
  submitTaskBtn.textContent = editing ? "保存编辑" : "创建任务";
  backToTaskBtn.hidden = !editing;
  sourceSelect.disabled = editing;
  targetTypeSelect.disabled = editing;
  targetInput.disabled = editing;
}

async function runTask(taskId) {
  if (state.runningTaskIds.has(taskId)) return;
  state.runningTaskIds.add(taskId);
  state.selectedTaskId = taskId;
  renderTasks();
  renderTaskDetail(selectedTask());
  showStatus("正在检查这个任务；其他按钮和页面可以继续使用。", "info");

  try {
    const data = await api(`/api/tasks/${encodeURIComponent(taskId)}/run`, { method: "POST" });
    const sentText = data.result.delivered > 0 ? `，已发微信 ${data.result.delivered} 条` : "";
    const failedText = data.result.deliveryFailures > 0 ? `，发送失败 ${data.result.deliveryFailures} 条` : "";
    await refresh({ noLock: true });
    showStatus(`运行完成：${runStatusLabel(data.result.status)}；读取 ${data.result.fetched} 条，新增待通知 ${data.result.queued} 条${sentText}${failedText}。`, data.result.status === "ok" && data.result.deliveryFailures === 0 ? "ok" : "error");
  } catch (error) {
    showStatus(`运行任务失败：${errorMessage(error)}`, "error");
  } finally {
    state.runningTaskIds.delete(taskId);
    renderTasks();
    renderTaskDetail(selectedTask());
    updateNavSummary();
  }
}

async function toggleTask(task) {
  await withUiLock(async () => {
    const action = task.enabled ? "pause" : "resume";
    await api(`/api/tasks/${encodeURIComponent(task.id)}/${action}`, { method: "POST" });
    showStatus(task.enabled ? "任务已暂停" : "任务已恢复", "ok");
    await refresh();
  }, "切换任务状态失败");
}

async function clearTaskOutbox(task) {
  const count = task.status?.outboxCount || 0;
  const confirmed = window.confirm(`确认清理这个任务的待通知队列吗？\n${task.name}\n当前 ${count} 条内容会被移除，不会发送。`);
  if (!confirmed) return;
  await withUiLock(async () => {
    const result = await api(`/api/tasks/${encodeURIComponent(task.id)}/clear-outbox`, {
      method: "POST",
      body: { confirmClear: true },
    });
    if (state.selectedTaskId === task.id) {
      state.loadedOutbox = [];
      renderOutbox([]);
    }
    await refresh();
    showStatus(`已清理 ${result.cleared} 条待通知内容。`, "ok");
  }, "清理待通知失败");
}

async function deleteTask(task) {
  const confirmed = window.confirm(`确认删除这个监控任务吗？\n${task.name}\n任务状态和待通知队列也会一起删除。`);
  if (!confirmed) return;
  await withUiLock(async () => {
    await api(`/api/tasks/${encodeURIComponent(task.id)}/delete`, {
      method: "POST",
      body: { confirmDelete: true },
    });
    if (state.selectedTaskId === task.id) state.selectedTaskId = null;
    await refresh();
    showStatus("任务已删除", "ok");
  }, "删除任务失败");
}

async function loadOutbox(taskId, options = {}) {
  state.selectedTaskId = taskId;
  try {
    const data = await api(`/api/tasks/${encodeURIComponent(taskId)}/events?limit=20`);
    state.loadedOutbox = data.outbox;
    renderOutbox(data.outbox);
    updateNotificationButtons();
    renderTaskDetail(selectedTask());
    renderTasks();
    updateNavSummary();
  } catch (error) {
    state.loadedOutbox = [];
    renderOutbox([]);
    updateNotificationButtons();
    updateNavSummary();
    if (!options.quiet) showStatus(`读取待通知失败：${errorMessage(error)}`, "error");
  }
}

async function loadRuns(taskId, options = {}) {
  state.selectedTaskId = taskId;
  try {
    const data = await api(`/api/tasks/${encodeURIComponent(taskId)}/runs?limit=20`);
    state.loadedRuns = data.runs;
    renderRuns(data.runs);
    renderTaskDetail(selectedTask());
    renderTasks();
    updateNavSummary();
  } catch (error) {
    state.loadedRuns = [];
    renderRuns([]);
    updateNavSummary();
    if (!options.quiet) showStatus(`读取运行历史失败：${errorMessage(error)}`, "error");
  }
}

async function loadNotificationHistory(taskId, options = {}) {
  state.selectedTaskId = taskId;
  try {
    const data = await api(`/api/tasks/${encodeURIComponent(taskId)}/notifications-history?limit=50`);
    state.loadedNotificationHistory = data.notifications;
    renderNotificationHistory(data.notifications);
    updateNavSummary();
  } catch (error) {
    state.loadedNotificationHistory = [];
    renderNotificationHistory([]);
    updateNavSummary();
    if (!options.quiet) showStatus(`读取发送历史失败：${errorMessage(error)}`, "error");
  }
}

function hasTaskAiReview(task) {
  if (!task) return false;
  const boundAiTask = state.aiReviewTasks?.find((r) => r.enabled && r.taskIds?.includes(task.id));
  if (boundAiTask) return true;
  return task.ai?.review?.enabled === true && Boolean(task.ai?.review?.instructions?.trim());
}

function renderTaskDetail(task) {
  if (!task) {
    detailTitle.textContent = "选择任务查看";
    detailBody.innerHTML = '<div class="empty">点击任务里的“打开详情”，这里会显示设置、最近待通知和运行记录。</div>';
    return;
  }

  const latestRun = [...state.loadedRuns].reverse()[0];
  const latestOutbox = state.loadedOutbox[0];
  detailTitle.textContent = task.name;

  const monitors = task.monitors?.length ? task.monitors : [{ target: task.source.target, filters: task.filters }];
  const keywordsList = [...new Set(monitors.flatMap((m) => m.filters?.keywords ?? []))];

  const boundAiTask = state.aiReviewTasks?.find((r) => r.taskIds?.includes(task.id));
  const isAiActive = hasTaskAiReview(task);
  const aiInstructions = boundAiTask?.instructions || task.ai?.review?.instructions?.trim();

  detailBody.innerHTML = `
    <div class="detailHeroCard">
      <div class="detailHeroTitleRow">
        <div>
          <h3 class="detailHeroName">${escapeHtml(task.name)}</h3>
          <span class="detailHeroSub">ID: ${escapeHtml(task.id)}</span>
        </div>
        <div class="detailHeroBadges">
          <span class="tagPill sourcePill">${escapeHtml(sourceLabel(task.source.type))}</span>
          <span class="tagPill profilePill ${task.profile === "production" ? "prod" : "test"}">${escapeHtml(taskProfileLabel(task.profile || "production"))}</span>
          <span class="badge ${task.enabled ? "on" : "off"}">${task.enabled ? "运行中" : "已暂停"}</span>
        </div>
      </div>
    </div>

    <div class="detailGridTwoCol">
      <div class="detailCardBlock">
        <h4 class="detailCardTitle">监控概况与排期</h4>
        <div class="detailKvs">
          <div class="detailKvRow"><span class="label">平台类型</span><strong>${escapeHtml(sourceLabel(task.source.type))}</strong></div>
          <div class="detailKvRow"><span class="label">初始记录状态</span><strong>${task.status.baselineEstablished ? "已完成 (之后只看新内容)" : "未完成"}</strong></div>
          <div class="detailKvRow"><span class="label">检查间隔</span><strong>${Math.round(task.schedule.intervalMs / 60000)} 分钟</strong></div>
          <div class="detailKvRow"><span class="label">上次检查时间</span><strong>${escapeHtml(formatDateTime(task.status.lastRunAt) || "未运行")}</strong></div>
          <div class="detailKvRow"><span class="label">下次计划检查</span><strong>${escapeHtml(formatDateTime(task.status.nextRunAt) || (task.enabled ? "已到时间" : "已暂停"))}</strong></div>
        </div>

        <div class="detailSubBlock">
          <strong class="subBlockTitle">监控目标清单 (${monitors.length} 项)</strong>
          <div class="monitorItemsDetailList">
            ${monitors.map((m, idx) => renderMonitorDetailItem(task, m, idx)).join("")}
          </div>
        </div>
      </div>

      <div class="detailCardBlock">
        <h4 class="detailCardTitle">运行数据与计数</h4>
        <div class="taskMetricsGrid compactGrid">
          <div class="metricBox">
            <span class="metricLabel">已看内容</span>
            <strong class="metricValue">${task.status.seenCount}</strong>
          </div>
          <div class="metricBox ${task.status.pendingOutboxCount > 0 ? "hasPending" : ""}">
            <span class="metricLabel">待通知</span>
            <strong class="metricValue">${task.status.pendingOutboxCount}</strong>
          </div>
          <div class="metricBox">
            <span class="metricLabel">待 AI 审核</span>
            <strong class="metricValue">${task.status.reviewPendingCount}</strong>
          </div>
          <div class="metricBox">
            <span class="metricLabel">连续失败</span>
            <strong class="metricValue">${task.status.consecutiveFailures} 次</strong>
          </div>
        </div>
        <div class="detailKvs" style="margin-top: 12px;">
          <div class="detailKvRow"><span class="label">最近运行状态</span><strong>${escapeHtml(runStatusLabel(task.status.lastRunStatus))}</strong></div>
          <div class="detailKvRow"><span class="label">最近抓取摘要</span><strong>${latestRun ? `${runStatusLabel(latestRun.status)}，读取 ${latestRun.fetched} 条` : "暂无"}</strong></div>
          <div class="detailKvRow"><span class="label">最近待通知事件</span><strong>${escapeHtml(latestOutbox?.event?.title || "暂无")}</strong></div>
        </div>
      </div>
    </div>

    <div class="detailCardBlock">
      <h4 class="detailCardTitle">筛选规则</h4>
      <div class="detailKvs">
        <div class="detailKvRow"><span class="label">筛选关键词</span><div>${keywordsList.length ? keywordsList.map(k => `<span class="filterKeyword">${escapeHtml(k)}</span>`).join(" ") : "<em>无全局关键词限制 (接收全部)</em>"}</div></div>
      </div>
    </div>

    <div class="detailCardBlock">
      <h4 class="detailCardTitle">通知策略</h4>
      <div class="detailKvs">
        <div class="detailKvRow"><span class="label">通知通道</span><strong>${escapeHtml(notificationLabel(task.notification.channel))}</strong></div>
        <div class="detailKvRow"><span class="label">单条发送模式</span><strong>${escapeHtml(notificationDeliveryModeLabel(task.notification.deliveryMode))}</strong></div>
        <div class="detailKvRow"><span class="label">多条发送节奏</span><strong>${escapeHtml(notificationBatchLabel(task.notification))}</strong></div>
        <div class="detailKvRow"><span class="label">免打扰时间</span><strong>${escapeHtml(quietHoursLabel(task.notification))}</strong></div>
        <div class="detailKvRow"><span class="label">每小时通知上限</span><strong>${escapeHtml(rateLimitLabel(task.notification))}</strong></div>
        <div class="detailKvRow"><span class="label">失败重试间隔</span><strong>${escapeHtml(retryDelayLabel(task.notification))} (最多 ${escapeHtml(maxAttemptsLabel(task.notification))})</strong></div>
      </div>
    </div>

    ${renderNotificationDiagnosis(task)}

    ${isAiActive ? `
      <div class="detailCardBlock">
        <h4 class="detailCardTitle">AI 审核任务配置</h4>
        <div class="detailKvs">
          <div class="detailKvRow"><span class="label">关联 AI 任务</span><strong>${escapeHtml(boundAiTask?.name || task.name + " 审核")}</strong></div>
          <div class="detailKvRow"><span class="label">AI 审核状态</span><strong>已启用</strong></div>
          <div class="detailKvRow"><span class="label">AI 审核用量</span><strong>${escapeHtml(aiReviewUsageLabel(task.status.aiReviewUsageToday))}</strong></div>
        </div>
        ${aiInstructions ? `
          <div class="detailSubBlock" style="margin-top: 14px;">
            <strong class="subBlockTitle">AI 审核 Prompt 提示词说明</strong>
            <div class="aiPromptBox">
              <pre class="promptCode"><code>${escapeHtml(aiInstructions)}</code></pre>
            </div>
          </div>
        ` : ""}
        <div class="detailSubBlock" style="margin-top: 14px;">
          <strong class="subBlockTitle">最近审核样例</strong>
          ${renderRecentAiReviews(task.status.recentAiReviews)}
        </div>
      </div>
    ` : ""}
  `;
}

function renderMonitorDetailItem(task, monitor, index) {
  const status = monitorStatusFor(task, monitor);
  const baselineText = status?.baselineEstablished ? "已完成初始记录" : "等待首次检查";
  const stateClass = status?.baselineEstablished ? "ready" : "pending";
  const lastRunText = status?.lastRunAt ? `；上次 ${formatDateTimeShort(status.lastRunAt)}` : "";
  const errorHtml = status?.lastError
    ? `<span class="itemSub errorText">最近错误: ${escapeHtml(monitorErrorDiagnostic(status.lastError))}</span>`
    : "";
  return `
              <div class="monitorDetailItem ${stateClass}">
                <span class="itemIdx">${index + 1}.</span>
                <div class="itemBody">
                  <strong>${escapeHtml(monitor.label || describeTarget(task.source.type, monitor.target))}</strong>
                  <span class="itemSub">通知范围: ${escapeHtml(monitor.filters?.keywords?.length ? monitor.filters.keywords.join(", ") : "全部新内容")}</span>
                  <span class="itemSub">状态: ${escapeHtml(baselineText)}；已看 ${status?.seenCount ?? 0} 条${escapeHtml(lastRunText)}</span>
                  ${errorHtml}
                </div>
              </div>
            `;
}

function monitorStatusFor(task, monitor) {
  const id = monitor.id || `${monitor.type || task.source.type}:${monitor.target}`;
  return task.status?.monitors?.find((item) => item.id === id) || null;
}

function monitorErrorDiagnostic(message) {
  if (!message) return "";
  if (String(message).includes("AUTH_REQUIRED")) {
    return `${message} 处理建议：在 OpenCLI Browser 里重新打开对应平台并确认账号已登录，然后回到这里手动运行一次任务。`;
  }
  return message;
}

function renderNotificationDiagnosis(task) {
  const items = notificationDiagnosisItems(task);
  return `
    <div class="detailCardBlock">
      <h4 class="detailCardTitle">为什么还没通知</h4>
      <div class="diagnosisList">
        ${items.map((item) => `
          <div class="diagnosisItem ${item.level}">
            <strong>${escapeHtml(item.title)}</strong>
            <span>${escapeHtml(item.body)}</span>
          </div>
        `).join("")}
      </div>
    </div>
  `;
}

function notificationDiagnosisItems(task) {
  const outbox = state.loadedOutbox || [];
  const pendingItems = outbox.filter((item) => item.status === "pending");
  const failedItems = outbox.filter((item) => item.status === "failed");
  const reviewPendingItems = outbox.filter((item) => item.status === "review_pending");
  const reviewFailedItems = outbox.filter((item) => item.status === "review_failed");
  const items = [];

  if (!task.enabled) {
    items.push({ level: "warn", title: "任务已暂停", body: "暂停期间不会自动检查新内容，也不会自动发送待通知内容。" });
  }

  if (task.notification.channel !== "weixin") {
    items.push({ level: "warn", title: "当前只记录不通知", body: "这个任务的通知方式是仅记录；需要编辑为微信提醒后才会进入微信发送链路。" });
  } else if (state.config && !state.config.weixinNotificationsConfigured) {
    const body = state.config.allowRealNotifications
      ? "真实通知总开关已打开，但微信账号、目标或 dry-run 开关还没有满足自动发送条件。"
      : "真实通知总开关未打开；待通知内容会留在队列里，手动预览不会真实发送。";
    items.push({ level: "warn", title: "微信自动发送未启用", body });
  }

  if (!task.status?.baselineEstablished) {
    items.push({ level: "info", title: "首次运行只做初始记录", body: "还没有完成初始记录的监控项会先记住已有内容，避免把历史内容当作新通知。" });
  }

  if (task.status?.lastRunStatus === "error" || task.status?.lastError) {
    items.push({ level: "error", title: "最近检查失败", body: monitorErrorDiagnostic(task.status.lastError || "最近一轮没有成功读取内容。") });
  }

  if (reviewPendingItems.length > 0 || task.status?.reviewPendingCount > 0) {
    items.push({ level: "info", title: "等待 AI 审核", body: `${reviewPendingItems.length || task.status.reviewPendingCount} 条内容还在审核队列里，审核通过后才会进入发送。` });
  }

  if (reviewFailedItems.length > 0) {
    const latest = reviewFailedItems[0]?.review?.reason;
    items.push({ level: "error", title: "AI 审核异常", body: latest ? `最近原因：${latest}` : "有内容审核失败，需要重新运行审核或检查模型配置。" });
  }

  if (failedItems.length > 0) {
    items.push({ level: "error", title: "发送失败待重试", body: notificationRetryDiagnostic(failedItems[0]) });
  }

  const quietReason = quietHoursDiagnosis(task.notification);
  if (quietReason) items.push({ level: "info", title: "当前处于免打扰时间", body: quietReason });

  const rateReason = rateLimitDiagnosis(task.notification);
  if (rateReason) items.push({ level: "info", title: "达到每小时发送上限", body: rateReason });

  const batchReason = messageBatchDiagnosis(task.notification, pendingItems);
  if (batchReason) items.push({ level: "info", title: "等待攒批条件", body: batchReason });

  if (pendingItems.length > 0 && !items.some((item) => item.title.includes("等待攒批") || item.title.includes("免打扰") || item.title.includes("发送失败"))) {
    items.push({ level: "ok", title: "已有待发送内容", body: `${pendingItems.length} 条内容正在等待下一次自动发送或手动发送。` });
  }

  if (items.length === 0) {
    items.push({ level: "ok", title: "暂时没有阻塞", body: "当前没有待通知内容；通常是还没发现命中新内容，或新内容已经发送完成。" });
  }

  return items.slice(0, 6);
}

function quietHoursDiagnosis(notification) {
  const quiet = notification?.quietHours;
  if (quiet?.enabled !== true) return "";
  const start = parseClockMinutes(quiet.start);
  const end = parseClockMinutes(quiet.end);
  if (start === null || end === null || start === end) return "";
  const now = new Date();
  const current = now.getHours() * 60 + now.getMinutes();
  const inQuiet = start < end
    ? current >= start && current < end
    : current >= start || current < end;
  return inQuiet ? `免打扰设置为 ${quiet.start} - ${quiet.end}，这段时间不会自动发送。` : "";
}

function rateLimitDiagnosis(notification) {
  const max = Number(notification?.rateLimit?.maxPerHour || 0);
  if (max <= 0) return "";
  const oneHourAgo = Date.now() - 60 * 60 * 1000;
  const sentLastHour = (state.loadedNotificationHistory || []).filter((item) => {
    const sentAt = Date.parse(item.sentAt);
    return !Number.isNaN(sentAt) && sentAt >= oneHourAgo;
  }).length;
  return sentLastHour >= max ? `过去 1 小时已发送 ${sentLastHour} 条，达到当前上限 ${max} 条。` : "";
}

function messageBatchDiagnosis(notification, pendingItems) {
  const batch = notification?.messageBatch;
  if (!batch || batch.mode === "immediate" || pendingItems.length === 0) return "";
  if (batch.mode === "count") {
    const count = Number(batch.count || 1);
    return pendingItems.length < count ? `当前待发送 ${pendingItems.length} 条，还需要达到 ${count} 条才会自动发送。` : "";
  }
  if (batch.mode === "time_window") {
    const firstCreatedAt = Date.parse(pendingItems[0]?.createdAt || "");
    const windowMs = Number(batch.windowMs || 0);
    if (Number.isNaN(firstCreatedAt) || windowMs <= 0) return "";
    const dueAt = firstCreatedAt + windowMs;
    return dueAt > Date.now() ? `最早一条将在 ${formatDateTime(new Date(dueAt).toISOString())} 达到发送窗口。` : "";
  }
  return "";
}

function parseClockMinutes(value) {
  const match = String(value || "").match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function renderRecentAiReviews(items = []) {
  if (!items.length) return '<div class="empty compactEmpty">还没有审核记录。</div>';
  return `
    <div class="reviewHistoryList">
      ${items.map((item) => `
        <div class="reviewHistoryItem ${reviewHistoryClass(item)}">
          <div>
            <strong>${escapeHtml(item.title || item.itemId)}</strong>
            <span>${escapeHtml(formatDateTime(item.reviewedAt) || "")}</span>
          </div>
          <span>${escapeHtml(aiReviewHistoryLabel(item))}</span>
          ${item.promptVersion ? `<span class="reviewPromptVersion">${escapeHtml(item.promptVersion)}</span>` : ""}
          ${item.reason ? `<p>${escapeHtml(item.reason)}</p>` : ""}
        </div>
      `).join("")}
    </div>
  `;
}

function reviewHistoryClass(item) {
  if (item.status === "review_failed") return "error";
  if (item.decision === "approved" || item.status === "pending") return "ok";
  if (item.decision === "rejected" || item.status === "review_rejected") return "warn";
  return "info";
}

function aiReviewHistoryLabel(item) {
  if (item.decision === "approved") return "通过";
  if (item.decision === "rejected") return "拒绝";
  if (item.status === "review_failed") return "异常";
  if (item.status === "pending") return "按规则放行";
  return outboxStatusLabel(item.status);
}

function detailSection(title, items) {
  return `
    <section class="detailSection">
      <h3>${escapeHtml(title)}</h3>
      <div class="detailGrid">${items.join("")}</div>
    </section>
  `;
}

function detailItem(label, value) {
  return `
    <div class="detailItem">
      <span>${escapeHtml(label)}</span>
      <strong>${escapeHtml(value)}</strong>
    </div>
  `;
}

function badge(text, tone = "") {
  return `<span class="badge ${escapeHtml(tone)}">${escapeHtml(text)}</span>`;
}

function renderOutbox(items) {
  if (!items.length) {
    outboxList.innerHTML = '<div class="empty">没有待通知内容。命中规则的新内容会先进入这里；任务选择微信提醒后会按当前策略发送。</div>';
    updateNotificationButtons();
    return;
  }

  outboxList.replaceChildren(...items.map((item) => {
    const event = item.event;
    const node = document.createElement("article");
    node.className = "outboxItem";
    node.innerHTML = `
      <div class="taskTitle">
        <strong>${escapeHtml(event.title || event.body || event.eventId)}</strong>
        <span class="badge">${escapeHtml(outboxStatusLabel(item.status))}</span>
      </div>
      <div class="metaRow">
        <span>${escapeHtml(sourceLabel(event.source))}</span>
        <span>${escapeHtml(event.author || "未知作者")}</span>
        <span>尝试 ${item.attempts} 次</span>
        ${item.review ? `<span>AI 审核 ${item.review.attempts} 次</span>` : ""}
      </div>
      <p class="muted">${escapeHtml(item.reason)}</p>
      ${outboxDiagnosticHtml(item)}
      ${item.review?.reason ? `<p class="muted">AI：${escapeHtml(item.review.reason)}</p>` : ""}
      ${event.url ? `<a href="${escapeAttribute(event.url)}" target="_blank" rel="noreferrer">${escapeHtml(event.url)}</a>` : ""}
    `;
    return node;
  }));
  updateNotificationButtons();
}

async function previewNextNotification() {
  const task = selectedTask();
  if (!task) {
    showStatus("请先选择一个任务", "error");
    return;
  }
  await withUiLock(async () => {
    const data = await api(`/api/tasks/${encodeURIComponent(task.id)}/notifications/preview-next`);
    state.notificationPreview = data;
    renderNotificationPreview(data);
    showStatus(data.preview ? "已生成第一条待通知预览" : "这个任务没有待通知内容", data.preview ? "ok" : "info");
  }, "生成预览失败");
}

async function dryRunNextNotification() {
  const task = selectedTask();
  if (!task) {
    showStatus("请先选择一个任务", "error");
    return;
  }
  await withUiLock(async () => {
    const data = await api(`/api/tasks/${encodeURIComponent(task.id)}/notifications/send-next`, { method: "POST", body: {} });
    state.notificationPreview = data;
    renderNotificationPreview(data);
    const tone = data.blocked ? "error" : "ok";
    showStatus(notificationSendMessage(data), tone);
    await loadOutbox(task.id, { quiet: true });
  }, "微信发送调试失败");
}

async function sendNextNotification() {
  const task = selectedTask();
  if (!task) {
    showStatus("请先选择一个任务", "error");
    return;
  }
  if (task.notification?.channel !== "weixin") {
    showStatus("这个任务当前是“仅记录，不通知”；先编辑为“微信提醒我”后再发送。", "error");
    return;
  }
  const item = firstPendingOutboxItem();
  if (!item) {
    showStatus("这个任务没有待通知内容", "info");
    return;
  }
  const event = item.event || {};
  const title = event.title || event.body || item.eventId || "第一条待通知";
  const confirmed = window.confirm(`即将发送 1 条微信通知：\n${title}\n\n成功后会从待通知队列移除。确定发送吗？`);
  if (!confirmed) return;

  await withUiLock(async () => {
    const data = await api(`/api/tasks/${encodeURIComponent(task.id)}/notifications/send-next`, {
      method: "POST",
      body: { confirmRealSend: true },
    });
    state.notificationPreview = data;
    renderNotificationPreview(data);
    const tone = data.sent ? "ok" : (data.blocked || data.reason === "delivery_failed" ? "error" : "info");
    showStatus(notificationSendMessage(data), tone);
    await loadOutbox(task.id, { quiet: true });
  }, "微信发送失败");
}

function renderNotificationPreview(result) {
  if (!result?.preview) {
    notificationPreview.hidden = true;
    notificationPreview.innerHTML = "";
    return;
  }
  const commandHint = result.dryRunCommands?.length
    ? '<p class="muted">已生成微信发送调试命令；账号和目标已打码，待通知队列不会被清空。</p>'
    : "";
  const resultHint = notificationSendMessage(result);
  notificationPreview.hidden = false;
  notificationPreview.innerHTML = `
    <div class="taskTitle">
      <strong>第一条待通知预览</strong>
      <span class="badge">${escapeHtml(notificationReasonLabel(result.reason))}</span>
    </div>
    <pre class="previewText">${escapeHtml(result.preview.notificationText)}</pre>
    <div class="metaRow">
      <span>待处理 ${result.pendingCount} 条</span>
      <span>状态：${escapeHtml(outboxStatusLabel(result.preview.status))}</span>
      <span>尝试 ${result.preview.attempts} 次</span>
    </div>
    ${commandHint}
    ${result.reason ? `<p class="muted">${escapeHtml(resultHint)}</p>` : ""}
  `;
}

function updateNotificationButtons() {
}

function firstPendingOutboxItem() {
  return state.loadedOutbox.find((item) => item.status === "pending" || item.status === "failed");
}

function outboxDiagnosticHtml(item) {
  const lines = [];
  if (item.lastError) lines.push(`最近发送失败：${item.lastError}`);
  if (item.status === "failed") lines.push(notificationRetryDiagnostic(item));
  if (item.status === "review_failed" && item.review?.reason) lines.push(`AI 审核异常：${item.review.reason}`);
  return lines.filter(Boolean).map((line) => `<p class="muted errorText">${escapeHtml(line)}</p>`).join("");
}

function notificationRetryDiagnostic(item) {
  const notification = item.notification || selectedTask()?.notification || {};
  const maxAttempts = Number(notification.maxAttempts || 0);
  if (maxAttempts > 0 && item.attempts >= maxAttempts) {
    return `已达到最多重试次数 ${maxAttempts} 次，需要手动处理或编辑任务后重试。`;
  }
  const retryDelayMs = Number(notification.retryDelayMs || 0);
  if (retryDelayMs <= 0 || !item.updatedAt) return "下次运行会立即重试。";
  const retryAt = new Date(new Date(item.updatedAt).getTime() + retryDelayMs);
  if (Number.isNaN(retryAt.getTime())) return "下次达到重试间隔后会自动重试。";
  if (retryAt.getTime() <= Date.now()) return "重试间隔已到，下次运行会自动重试。";
  return `预计 ${formatDateTime(retryAt.toISOString())} 后可自动重试。`;
}

function renderRuns(items) {
  if (!items.length) {
    runList.innerHTML = '<div class="empty">没有运行历史</div>';
    return;
  }

  runList.replaceChildren(...[...items].reverse().map((item) => {
    const node = document.createElement("article");
    node.className = item.status === "error" ? "runItem error" : "runItem";
    node.innerHTML = `
      <strong>${escapeHtml(runStatusLabel(item.status))}</strong>
      <span>读取 ${item.fetched}</span>
      <span>初始记录 ${item.baselineAdded}</span>
      <span>待通知 ${item.queued}</span>
      <span>通知失败 ${item.deliveryFailures}</span>
      <span>${escapeHtml(formatDateTime(item.finishedAt || item.startedAt) || "")}</span>
      ${item.error ? `<span class="runError">${escapeHtml(item.error)}</span>` : ""}
    `;
    return node;
  }));
}

function renderNotificationHistory(items) {
  if (!items.length) {
    notificationHistoryList.innerHTML = '<div class="empty">还没有发送记录。发送成功或失败后会在这里保留最近摘要。</div>';
    return;
  }

  notificationHistoryList.replaceChildren(...[...items].reverse().map((item) => {
    const failed = item.status === "failed";
    const when = failed ? item.failedAt : item.sentAt;
    const node = document.createElement("article");
    node.className = "runItem";
    node.innerHTML = `
      <strong>${escapeHtml(item.title || item.itemId)}</strong>
      <span class="badge ${failed ? "off" : "on"}">${failed ? "发送失败" : "已发送"}</span>
      <span>${escapeHtml(item.source || "未知来源")}</span>
      <span>${escapeHtml(failed ? (item.error || item.reason || "") : (item.reason || ""))}</span>
      <span>${escapeHtml(formatDateTime(when) || "")}</span>
    `;
    return node;
  }));
}

let activeAuditForModal = null;

function renderAudit() {
  if (!auditList) return;
  renderAuditActionFilterOptions();
  const entries = filteredAuditEntries();
  const totalPages = Math.max(1, Math.ceil(entries.length / state.auditFilters.pageSize));
  state.auditFilters.page = Math.min(Math.max(1, state.auditFilters.page), totalPages);
  const start = (state.auditFilters.page - 1) * state.auditFilters.pageSize;
  const pageItems = entries.slice(start, start + state.auditFilters.pageSize);
  auditTitle.textContent = `${entries.length}/${state.auditEntries.length} 条`;
  updateNavSummary();
  if (!state.auditEntries.length) {
    auditList.innerHTML = '<div class="empty">暂无操作记录</div>';
    renderAuditPager(entries.length, totalPages);
    return;
  }
  if (!pageItems.length) {
    auditList.innerHTML = '<div class="empty">没有符合筛选条件的操作记录</div>';
    renderAuditPager(entries.length, totalPages);
    return;
  }

  auditList.replaceChildren(...pageItems.map((entry) => {
    const node = document.createElement("article");
    node.className = entry.ok === false ? "auditItem error" : "auditItem";
    const detail = formatAuditDetail(entry.detail);
    const rollbackable = canRollbackAudit(entry);

    node.innerHTML = `
      <div class="auditItemMain">
        <div class="taskTitle">
          <strong>${escapeHtml(auditActionLabel(entry.action))}</strong>
          <span class="badge ${entry.ok === false ? "off" : "on"}">${entry.ok === false ? "失败" : "成功"}</span>
        </div>
        <div class="metaRow">
          <span>${escapeHtml(formatDateTime(entry.at) || "")}</span>
          ${entry.targetType ? `<span class="tagPill">${escapeHtml(entry.targetType)}</span>` : ""}
          ${entry.targetId ? `<span>ID: ${escapeHtml(entry.targetId)}</span>` : ""}
        </div>
        ${detail ? `<p class="muted">${escapeHtml(detail)}</p>` : ""}
      </div>
      <div class="auditItemActions">
        <button type="button" class="secondary compactBtn" data-action="view">查看详情</button>
        ${rollbackable ? '<button type="button" class="warning compactBtn" data-action="rollback">撤销 / 回退</button>' : ''}
      </div>
    `;

    node.querySelector('[data-action="view"]')?.addEventListener("click", () => openAuditDetail(entry));
    node.querySelector('[data-action="rollback"]')?.addEventListener("click", () => confirmRollbackAudit(entry));

    return node;
  }));
  renderAuditPager(entries.length, totalPages);
}

function filteredAuditEntries() {
  return state.auditEntries.filter((entry) => {
    if (state.auditFilters.action !== "all" && entry.action !== state.auditFilters.action) return false;
    if (state.auditFilters.result === "ok" && entry.ok === false) return false;
    if (state.auditFilters.result === "failed" && entry.ok !== false) return false;
    const query = state.auditFilters.query.toLowerCase();
    if (!query) return true;
    const haystack = [
      entry.action,
      auditActionLabel(entry.action),
      entry.targetType,
      entry.targetId,
      formatAuditDetail(entry.detail),
      entry.at,
    ].filter(Boolean).join(" ").toLowerCase();
    return haystack.includes(query);
  });
}

function renderAuditActionFilterOptions() {
  if (!auditActionFilter) return;
  const current = state.auditFilters.action;
  const actions = [...new Set(state.auditEntries.map((entry) => entry.action).filter(Boolean))].sort();
  auditActionFilter.replaceChildren(
    optionNode("all", "全部操作", current === "all"),
    ...actions.map((action) => optionNode(action, auditActionLabel(action), current === action)),
  );
}

function optionNode(value, label, selected = false) {
  const option = document.createElement("option");
  option.value = value;
  option.textContent = label;
  option.selected = selected;
  return option;
}

function renderAuditPager(total, totalPages) {
  if (!auditPager) return;
  if (total <= state.auditFilters.pageSize) {
    auditPager.innerHTML = "";
    return;
  }
  auditPager.innerHTML = `
    <button class="secondary compactBtn" type="button" data-page="prev"${state.auditFilters.page <= 1 ? " disabled" : ""}>上一页</button>
    <span>第 ${state.auditFilters.page} / ${totalPages} 页</span>
    <button class="secondary compactBtn" type="button" data-page="next"${state.auditFilters.page >= totalPages ? " disabled" : ""}>下一页</button>
  `;
  auditPager.querySelector('[data-page="prev"]')?.addEventListener("click", () => {
    state.auditFilters.page -= 1;
    renderAudit();
  });
  auditPager.querySelector('[data-page="next"]')?.addEventListener("click", () => {
    state.auditFilters.page += 1;
    renderAudit();
  });
}

function canRollbackAudit(entry) {
  if (!entry || entry.ok === false) return false;
  const action = entry.action;
  if (action === "audit.rollback" || action === "auth.login" || action === "worker.run_due" || action === "review.run" || action === "data.backup") return false;
  if (["task.pause", "task.resume", "task.create", "task.upsert"].includes(action)) return true;
  if (["task.update", "task.delete", "ai_model_config.create", "ai_model_config.update", "ai_model_config.delete", "ai_review_task.create", "ai_review_task.update", "ai_review_task.delete", "persona.create", "persona.update", "persona.delete"].includes(action)) {
    return Boolean(entry.snapshot?.previousTask || entry.snapshot?.previousConfig || entry.snapshot?.previousReviewTask || entry.targetId);
  }
  return false;
}

function openAuditDetail(entry) {
  const auditDetailModal = document.querySelector("#auditDetailModal");
  const auditDetailContent = document.querySelector("#auditDetailContent");
  const auditDetailStatus = document.querySelector("#auditDetailStatus");
  const rollbackAuditBtn = document.querySelector("#rollbackAuditBtn");
  if (!auditDetailModal || !auditDetailContent) return;

  activeAuditForModal = entry;
  if (auditDetailStatus) auditDetailStatus.textContent = "";
  const rollbackable = canRollbackAudit(entry);
  if (rollbackAuditBtn) rollbackAuditBtn.hidden = !rollbackable;

  let snapshotHtml = "";
  if (entry.snapshot) {
    snapshotHtml = `
      <div class="auditDetailBlock">
        <strong class="blockTitle">数据快照 (Snapshot)</strong>
        <pre class="codeBlock"><code>${escapeHtml(JSON.stringify(entry.snapshot, null, 2))}</code></pre>
      </div>
    `;
  }

  let detailHtml = "";
  if (entry.detail) {
    detailHtml = `
      <div class="auditDetailBlock">
        <strong class="blockTitle">操作细节</strong>
        <pre class="codeBlock"><code>${escapeHtml(JSON.stringify(entry.detail, null, 2))}</code></pre>
      </div>
    `;
  }

  auditDetailContent.innerHTML = `
    <div class="auditDetailHeader">
      <div class="auditDetailRow">
        <span class="label">操作类型</span>
        <strong>${escapeHtml(auditActionLabel(entry.action))} (${escapeHtml(entry.action)})</strong>
      </div>
      <div class="auditDetailRow">
        <span class="label">操作结果</span>
        <span class="badge ${entry.ok === false ? "off" : "on"}">${entry.ok === false ? "失败" : "成功"}</span>
      </div>
      <div class="auditDetailRow">
        <span class="label">时间</span>
        <span>${escapeHtml(formatDateTime(entry.at) || "")}</span>
      </div>
      ${entry.targetType ? `<div class="auditDetailRow"><span class="label">目标类型</span><span>${escapeHtml(entry.targetType)}</span></div>` : ""}
      ${entry.targetId ? `<div class="auditDetailRow"><span class="label">目标 ID</span><span>${escapeHtml(entry.targetId)}</span></div>` : ""}
      ${entry.id ? `<div class="auditDetailRow"><span class="label">日志记录 ID</span><span>${escapeHtml(entry.id)}</span></div>` : ""}
    </div>
    ${detailHtml}
    ${snapshotHtml}
  `;

  auditDetailModal.hidden = false;
}

function closeAuditDetailModal() {
  const auditDetailModal = document.querySelector("#auditDetailModal");
  if (auditDetailModal) auditDetailModal.hidden = true;
  activeAuditForModal = null;
}

async function confirmRollbackAudit(entry) {
  const label = auditActionLabel(entry.action);
  const target = entry.targetId ? `（目标: ${entry.targetId}）` : "";
  if (!window.confirm(`确定要撤销 / 回退操作“${label}”${target}吗？\n将恢复执行前的对应状态。`)) return;

  await withUiLock(async () => {
    const result = await api("/api/audit/rollback", {
      method: "POST",
      body: { auditId: entry.id },
    });
    showStatus(result.message || "操作已成功回退", "ok");
    closeAuditDetailModal();
    await refresh();
  }, "回退操作失败");
}

async function api(path, options = {}) {
  const controller = options.timeoutMs ? new AbortController() : null;
  const timeout = controller
    ? setTimeout(() => controller.abort(), options.timeoutMs)
    : null;
  let response;
  const method = options.method || "GET";
  const headers = options.body ? { "content-type": "application/json" } : {};
  if (state.csrfToken && !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase())) {
    headers["x-watchtower-csrf"] = state.csrfToken;
  }
  try {
    response = await fetch(path, {
      method,
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller?.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`${options.timeoutLabel || "请求"}超时：${Math.round((options.timeoutMs || 0) / 1000)} 秒内没有响应。`);
    }
    throw error;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
  const text = await response.text();
  const data = parseJsonResponse(text);
  if (response.status === 401 && !options.skipAuthRedirect) {
    state.authRequired = true;
    state.authenticated = false;
    renderAuth();
  }
  if (!response.ok) throw new Error(apiErrorMessage(path, response.status, data, text));
  return data;
}

function parseJsonResponse(text) {
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function apiErrorMessage(path, status, data, text) {
  const message = data.error || text || `HTTP ${status}`;
  if (
    status === 404 &&
    (path === "/api/ai-model-configs/fetch-models" || path === "/api/ai-model-configs/test-model")
  ) {
    return "当前后端服务还没有加载新版模型配置接口。请重启 npm run service，然后强刷页面再试。";
  }
  if (
    status === 404 &&
    (path === "/api/personas/render-card" || path === "/api/personas/organize-card" || path === "/api/personas/translate" || path.includes("/persona-files"))
  ) {
    return "当前后端服务还没有加载新版角色管理接口。请重启 npm run service，然后强刷页面再试。";
  }
  if (
    (path === "/api/personas/render-card" || path === "/api/personas/import-card") &&
    message.includes("persona description must be at most 500 characters")
  ) {
    return "当前后端仍在运行旧版角色卡导入逻辑。请重启 npm run service，然后强刷页面再试。";
  }
  return message;
}

function updateTargetTypeOptions(selectedValue) {
  const source = sourceSelect.value;
  const config = sourceCatalog[source];
  const types = config?.targetTypes ?? [{ value: "target", label: "目标", prefix: "", placeholder: "目标", help: "填写这个来源需要监控的目标。" }];
  targetTypeSelect.replaceChildren(...types.map((type) => {
    const option = document.createElement("option");
    option.value = type.value;
    option.textContent = type.label;
    return option;
  }));
  if (selectedValue && types.some((type) => type.value === selectedValue)) {
    targetTypeSelect.value = selectedValue;
  }
  sourceHelp.textContent = config?.help || "";
  updateTargetField();
}

function updateTargetField() {
  const targetType = currentTargetType();
  targetInput.placeholder = targetType.placeholder || "目标";
  targetInput.disabled = Boolean(targetType.fixed);
  targetInput.required = !targetType.fixed;
  if (targetType.fixed) targetInput.value = "";
  targetHelp.textContent = targetType.help || "";
}

function updateNotificationUi() {
  const channel = taskForm.elements.notificationChannel.value;
  const targetWrap = notificationTargetWrap;
  const targetTitle = document.getElementById("notificationTargetTitle");
  const targetInput = taskForm.elements.notificationTarget;

  if (channel === "noop") {
    if (targetWrap) targetWrap.hidden = true;
    targetInput.value = "";
    notificationHelp.textContent = "仅记录到待通知列表，不会主动向外部发消息。";
  } else if (channel === "in_app") {
    if (targetWrap) targetWrap.hidden = true;
    targetInput.value = "";
    notificationHelp.textContent = "保存在 Web 管理台站内信列表，随时查阅，无需配置外部密钥。";
  } else if (channel === "webhook") {
    if (targetWrap) targetWrap.hidden = false;
    if (targetTitle) targetTitle.textContent = "Webhook URL (可选)";
    targetInput.placeholder = "留空则使用系统环境变量配置的默认 Webhook 地址";
    notificationHelp.textContent = "通过 HTTP POST 推送 JSON 通知，可直接填写飞书/企业微信/钉钉群机器人 Webhook。";
  } else if (channel === "bark") {
    if (targetWrap) targetWrap.hidden = false;
    if (targetTitle) targetTitle.textContent = "Bark Key 或完整 URL (可选)";
    targetInput.placeholder = "例如: your_device_key 或 https://api.day.app/key/";
    notificationHelp.textContent = "推送至 iOS 系统的 Bark App；留空则使用系统环境变量配置的 Bark Key。";
  } else if (channel === "weixin") {
    if (targetWrap) targetWrap.hidden = true;
    targetInput.value = "me";
    notificationHelp.textContent = "当前微信提醒先按“发给自己”保守处理；确认能发给别人后再开放通知目标。";
  } else {
    if (targetWrap) targetWrap.hidden = true;
    notificationHelp.textContent = "";
  }
}

function updateNotificationTemplateUi() {
  const split = taskForm.elements.notificationDeliveryMode.value === "split_blocks";
  singleTemplateWrap.hidden = split;
  splitTemplateWrap.hidden = !split;
  if (split) {
    state.notificationMessageParts = notificationPartsFromTemplate(taskForm.elements.notificationTemplate.value || state.notificationMessageParts.join("\n\n"));
    renderNotificationParts();
    syncNotificationTemplateFromParts();
  }
}

function updateNotificationBatchUi() {
  const mode = taskForm.elements.notificationBatchMode.value;
  notificationBatchCountWrap.hidden = mode !== "count";
  notificationBatchWindowWrap.hidden = mode !== "time_window";
}

function addNotificationPart(value = "") {
  state.notificationMessageParts.push(value);
  renderNotificationParts();
  syncNotificationTemplateFromParts();
}

function renderNotificationParts() {
  if (!notificationPartList) return;
  if (!state.notificationMessageParts.length) state.notificationMessageParts = [""];
  const items = state.notificationMessageParts.map((value, index) => {
    const item = document.createElement("article");
    item.className = "notificationPart";
    item.innerHTML = `
      <strong class="notificationPartTitle">消息 ${index + 1}</strong>
      <textarea data-field="part" rows="1" placeholder="例如 {author}">${escapeHtml(value)}</textarea>
      <button type="button" class="secondary" data-action="remove" ${state.notificationMessageParts.length <= 1 ? "disabled" : ""}>删除</button>
    `;
    const textarea = item.querySelector('[data-field="part"]');
    autoResizeTextarea(textarea);
    textarea.addEventListener("input", (event) => {
      state.notificationMessageParts[index] = event.target.value;
      autoResizeTextarea(event.target);
      syncNotificationTemplateFromParts();
    });
    item.querySelector('[data-action="remove"]').addEventListener("click", () => {
      state.notificationMessageParts.splice(index, 1);
      renderNotificationParts();
      syncNotificationTemplateFromParts();
    });
    return item;
  });
  notificationPartList.replaceChildren(...items);
  notificationPartList.querySelectorAll('[data-field="part"]').forEach((textarea) => autoResizeTextarea(textarea));
}

function autoResizeTextarea(textarea) {
  textarea.style.height = "auto";
  textarea.style.height = `${textarea.scrollHeight}px`;
}

function syncNotificationTemplateFromParts() {
  if (taskForm.elements.notificationDeliveryMode.value !== "split_blocks") return;
  taskForm.elements.notificationTemplate.value = state.notificationMessageParts.map((part) => part.trim()).filter(Boolean).join("\n\n");
}

function notificationPartsFromTemplate(template) {
  const parts = String(template || "")
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length ? parts : ["{author}", "{url}", "{extractedCode}"];
}

function notificationTemplateForSubmit(deliveryMode) {
  if (deliveryMode === "split_blocks") syncNotificationTemplateFromParts();
  return textValue(taskForm.elements.notificationTemplate.value);
}

function buildTarget(sourceType, targetTypeValue, rawValue) {
  const targetType = (sourceCatalog[sourceType]?.targetTypes ?? []).find((item) => item.value === targetTypeValue) ?? currentTargetType();
  if (targetType.fixed) return targetType.fixed;
  const value = rawValue.trim();
  return `${targetType.prefix || ""}${value}`;
}

function currentTargetType() {
  const source = sourceSelect.value;
  const config = sourceCatalog[source];
  return (config?.targetTypes ?? []).find((item) => item.value === targetTypeSelect.value) ?? config?.targetTypes?.[0] ?? {};
}

function inferTargetType(sourceType, target) {
  const types = sourceCatalog[sourceType]?.targetTypes ?? [];
  return types.find((type) => type.fixed === target)?.value
    || types.find((type) => type.prefix && target.startsWith(type.prefix))?.value
    || types[0]?.value;
}

function stripTargetPrefix(sourceType, target) {
  const types = sourceCatalog[sourceType]?.targetTypes ?? [];
  const fixed = types.find((type) => type.fixed === target);
  if (fixed) return "";
  const typed = types.find((type) => type.prefix && target.startsWith(type.prefix));
  return typed ? target.slice(typed.prefix.length) : target;
}

function describeTarget(sourceType, target) {
  const typeValue = inferTargetType(sourceType, target);
  const type = (sourceCatalog[sourceType]?.targetTypes ?? []).find((item) => item.value === typeValue);
  if (!type) return target;
  const value = stripTargetPrefix(sourceType, target);
  return value ? `${type.label}：${value}` : type.label;
}

function describeTaskMonitors(task) {
  const monitors = task.monitors?.length ? task.monitors : [{ target: task.source.target }];
  if (monitors.length === 1) return describeTarget(task.source.type, monitors[0].target);
  return `${monitors.length} 个监控项：${monitors.slice(0, 3).map((monitor) => monitor.label || describeTarget(task.source.type, monitor.target)).join("；")}${monitors.length > 3 ? "…" : ""}`;
}

function renderMonitorSummary(task) {
  const monitors = task.monitors?.length ? task.monitors : [{ target: task.source.target, filters: task.filters }];
  return monitors.map((monitor, index) => {
    const label = monitor.label || describeTarget(task.source.type, monitor.target);
    const keywords = monitor.filters?.keywords?.length ? monitor.filters.keywords.join(", ") : "全部新内容";
    return `${index + 1}. ${label}；通知范围：${keywords}`;
  }).join("\n");
}

function monitorKeywordsSummary(task) {
  const monitors = task.monitors?.length ? task.monitors : [{ filters: task.filters }];
  const keywords = [...new Set(monitors.flatMap((monitor) => monitor.filters?.keywords ?? []))];
  return keywords.length ? keywords.join(", ") : "各监控项全部新内容";
}

function monitorStateSummary(task) {
  const monitors = task.status?.monitors ?? [];
  if (!monitors.length) {
    return {
      level: task.status?.baselineEstablished ? "ready" : "pending",
      text: task.status?.baselineEstablished ? "已完成初始记录" : "等待首次检查",
    };
  }
  const total = monitors.length;
  const errored = monitors.filter((monitor) => monitor.lastError).length;
  const ready = monitors.filter((monitor) => monitor.baselineEstablished && !monitor.lastError).length;
  const pending = monitors.filter((monitor) => !monitor.baselineEstablished && !monitor.lastError).length;
  const parts = [`${total} 项`];
  if (ready) parts.push(`${ready} 已建立`);
  if (pending) parts.push(`${pending} 等首次检查`);
  if (errored) parts.push(`${errored} 异常`);
  return {
    level: errored ? "error" : pending ? "pending" : "ready",
    text: parts.join("，"),
  };
}

function summarizeTasks(tasks) {
  const enabled = tasks.filter((task) => task.enabled).length;
  const production = tasks.filter((task) => (task.profile || "test") === "production").length;
  const outbox = tasks.reduce((sum, task) => sum + task.status.pendingOutboxCount, 0);
  const review = tasks.reduce((sum, task) => sum + task.status.reviewPendingCount, 0);
  const errors = tasks.filter((task) => task.status.lastRunStatus === "error").length;
  return `${enabled}/${tasks.length} 运行中，正式 ${production}，待通知 ${outbox}，待 AI 审核 ${review}，异常任务 ${errors}`;
}

function selectedTask() {
  return state.tasks.find((task) => task.id === state.selectedTaskId) || null;
}

function formatDateTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
}

function formatDateTimeShort(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function formatTime(value) {
  const date = value instanceof Date ? value : new Date(value);
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
}

function showStatus(message, tone = "info") {
  if (!statusBanner) return;
  if (tone === "error") {
    statusBanner.hidden = false;
    statusBanner.textContent = message;
    statusBanner.className = `statusBanner ${tone}`;
  } else {
    statusBanner.hidden = true;
  }
}

function disableBrowserAutocomplete() {
  document.querySelectorAll("form").forEach((form) => {
    form.setAttribute("autocomplete", "off");
  });
  document.querySelectorAll("input, textarea").forEach((field) => {
    if (field.type === "file" || field.type === "checkbox") return;
    field.setAttribute("autocomplete", field.type === "password" ? "new-password" : "off");
    field.setAttribute("autocapitalize", "off");
    field.setAttribute("spellcheck", "false");
  });
}

function sourceLabel(source) {
  return sourceCatalog[source]?.label || source;
}

function modelProviderLabel(provider) {
  const labels = {
    openai_compatible: "OpenAI 兼容接口",
    openai: "OpenAI API",
    deepseek: "DeepSeek API",
    ollama: "本地 Ollama",
    lm_studio: "LM Studio",
    moonshot: "Moonshot",
    zai: "智谱 GLM",
    volcengine: "火山方舟",
    cerebras: "Cerebras",
    custom: "自定义 OpenAI 兼容 / 中转站",
  };
  return labels[provider] || provider || "OpenAI 兼容接口";
}

function aiReviewModelLabel(reviewTask, modelConfig) {
  if (reviewTask.provider !== "custom_api") return "跟随 OpenClaw";
  const model = reviewTask.model || modelConfig?.models?.[0];
  return model ? `${modelConfig?.name || "模型配置"} / ${model}` : modelConfig?.name || "模型配置";
}

function notificationLabel(value) {
  return notificationLabels[value] || value || "仅记录，不通知";
}

function quietHoursLabel(notification) {
  const quiet = notification?.quietHours;
  if (quiet?.enabled !== true) return "关闭";
  return `${quiet.start} - ${quiet.end}`;
}

function rateLimitLabel(notification) {
  const max = notification?.rateLimit?.maxPerHour;
  return max ? `${max} 条` : "不限";
}

function retryDelayLabel(notification) {
  const retryDelayMs = notification?.retryDelayMs;
  if (!retryDelayMs) return "立即重试";
  return `${Math.round(retryDelayMs / 60000)} 分钟`;
}

function maxAttemptsLabel(notification) {
  return notification?.maxAttempts ? `${notification.maxAttempts} 次` : "不限";
}

function notificationDeliveryModeLabel(value) {
  return value === "split_blocks" ? "按空行拆成多条" : "合并成一条";
}

function notificationBatchLabel(notification) {
  const batch = notification?.messageBatch;
  if (!batch || batch.mode === "immediate") return "发现后立即发送";
  if (batch.mode === "count") return `攒够 ${batch.count || 1} 条再发送`;
  if (batch.mode === "time_window") return `从第一条起等待 ${Math.round((batch.windowMs || 0) / 60000)} 分钟`;
  return "发现后立即发送";
}

function recentNotificationsLabel(items) {
  if (!Array.isArray(items) || items.length === 0) return "暂无";
  return items
    .map((item) => {
      const failed = item.status === "failed";
      const when = failed ? item.failedAt : item.sentAt;
      return `${formatDateTime(when)} ${failed ? "发送失败" : "已发送"} ${item.title || item.itemId}`;
    })
    .join(" / ");
}

function aiStrategyLabel(value) {
  return aiStrategyLabels[value] || value || "只用关键词规则";
}

function aiReviewLabel(task) {
  const review = task.ai?.review;
  if (review?.enabled !== true) return "关闭";
  const minutes = Math.max(1, Math.round((review.intervalMs || 300_000) / 60000));
  const maxItems = aiReviewMaxItemsLabel(review);
  const dailyLimit = aiReviewDailyLimitLabel(review);
  const monthlyLimit = aiReviewMonthlyLimitLabel(review);
  const onError = aiReviewOnErrorLabels[review.onError] || "先保留，暂不通知";
  return `开启，${minutes} 分钟一批，每轮${maxItems}，每日${dailyLimit}，每月${monthlyLimit}，${aiReviewModeLabels[review.mode] || "平衡"}，失败时${onError}`;
}

function aiReviewMaxItemsLabel(review) {
  if (!review?.maxItemsPerRun) return "不限";
  return `${review.maxItemsPerRun} 条`;
}

function aiReviewDailyLimitLabel(review) {
  if (!review?.maxItemsPerDay) return "不限";
  return `${review.maxItemsPerDay} 条`;
}

function aiReviewMonthlyLimitLabel(review) {
  if (!review?.maxItemsPerMonth) return "不限";
  return `${review.maxItemsPerMonth} 条`;
}

function aiReviewUsageLabel(usage) {
  if (!usage) return "0 条";
  const daily = usage.maxItemsPerDay ? `${usage.reviewed || 0}/${usage.maxItemsPerDay}` : `${usage.reviewed || 0}/不限`;
  const monthly = usage.maxItemsPerMonth ? `${usage.reviewedThisMonth || 0}/${usage.maxItemsPerMonth}` : `${usage.reviewedThisMonth || 0}/不限`;
  return `今日 ${daily} 条；本月 ${monthly} 条`;
}

function runStatusLabel(value) {
  return runStatusLabels[value] || value || "暂无";
}

function taskProfileLabel(value) {
  return taskProfileLabels[value] || "测试任务";
}

function outboxStatusLabel(value) {
  const labels = {
    pending: "待发送",
    sent: "已发送",
    failed: "发送失败",
    review_pending: "待 AI 审核",
    review_rejected: "AI 已拒绝",
    review_failed: "AI 审核异常",
  };
  return labels[value] || value || "待处理";
}

function notificationReasonLabel(value) {
  const labels = {
    outbox_empty: "没有待通知",
    notification_channel_not_weixin: "任务未设为微信提醒",
    dry_run: "调试预览",
    real_send_disabled: "后端保护未开启",
    dry_run_enabled: "发送保护中",
    delivered: "已发送",
    delivery_failed: "发送失败",
  };
  return labels[value] || "预览";
}

function notificationSendMessage(result) {
  const messages = {
    outbox_empty: "这个任务没有待通知内容",
    notification_channel_not_weixin: "这个任务当前是“仅记录，不通知”；先编辑为“微信提醒我”后再发送。",
    dry_run: "微信发送调试已完成：只生成预览，不发送，不清空待通知。",
    real_send_disabled: "真实发送被后端保护拦截；需要用 WATCHTOWER_ALLOW_REAL_NOTIFICATIONS=1 重启服务。",
    dry_run_enabled: "后端仍处于发送保护；需要 WATCHTOWER_WEIXIN_DRY_RUN=0 后才会发送。",
    delivered: "已发送 1 条通知。",
    delivery_failed: "发送失败，待通知内容已保留；请查看服务日志。",
  };
  return messages[result.reason] || "操作完成";
}

function auditActionLabel(action) {
  const labels = {
    "auth.login": "登录控制台",
    "task.create": "创建任务",
    "task.upsert": "保存任务",
    "task.update": "更新任务",
    "task.pause": "暂停任务",
    "task.resume": "恢复任务",
    "task.run_once": "运行任务",
    "task.clear_outbox": "清理待通知",
    "task.delete": "删除任务",
    "worker.run_due": "运行到期任务",
    "review.run": "运行 AI 审核",
    "ai_review_task.create": "创建 AI 审核任务",
    "ai_review_task.update": "更新 AI 审核任务",
    "ai_review_task.run": "运行 AI 审核任务",
    "ai_review_task.delete": "删除 AI 审核任务",
    "ai_model_config.create": "创建模型配置",
    "ai_model_config.update": "更新模型配置",
    "ai_model_config.fetch_models": "拉取模型列表",
    "ai_model_config.delete": "删除模型配置",
    "data.backup": "备份数据",
    "notification.send_next": "发送通知",
    "persona.create": "创建人设",
    "persona.update": "更新人设",
    "persona.import_card": "导入角色卡",
    "persona.import_card_update": "更新角色卡人设",
    "persona.activate": "切换当前人设记录",
    "persona.export_soul": "预览 SOUL 文本",
    "persona.export_files": "预览人设文件",
    "persona.sync_openclaw_soul": "同步 OpenClaw SOUL",
    "persona.sync_openclaw_files": "同步 OpenClaw 人设文件",
    "persona.apply_to_agent": "应用人设到 Agent",
    "persona.save_agent_files": "保存 Agent 人设文件",
    "persona.delete": "删除人设",
  };
  return labels[action] || action || "未知操作";
}

function formatAuditDetail(detail) {
  if (!detail || typeof detail !== "object") return "";
  return Object.entries(detail)
    .filter(([, value]) => value !== undefined && value !== "")
    .map(([key, value]) => `${key}: ${value}`)
    .join("，");
}

function setButtonsDisabled(disabled) {
  document.querySelectorAll("button").forEach((button) => {
    button.disabled = disabled;
  });
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function splitKeywords(value) {
  return [...new Set(value.split(/[,，\n]/).map((item) => item.trim()).filter(Boolean))];
}

function linesValue(value) {
  return [...new Set(String(value || "").split(/\n/).map((item) => item.trim()).filter(Boolean))];
}

function textValue(value) {
  const text = String(value || "").trim();
  return text || undefined;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char]);
}

function escapeAttribute(value) {
  return escapeHtml(value);
}

function cssEscape(value) {
  return window.CSS?.escape ? window.CSS.escape(String(value)) : String(value).replace(/["\\]/g, "\\$&");
}
