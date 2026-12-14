/**
 * Watchtower Knowledge Studio & Library
 * 沉浸式视听打点笔记工作台与跨平台知识资产库前端驱动模块
 */

let ctx = {
  state: null,
  api: null,
  showStatus: (msg, type) => console.log(msg, type),
  setActiveView: () => {},
  escapeHtml: (s) => String(s || ""),
  errorMessage: (e) => String(e),
};

export function initStudio(context) {
  if (context) ctx = { ...ctx, ...context };

  // 新建笔记模态框触发器
  document.querySelector("#newNoteBtn")?.addEventListener("click", () => openCreateNoteModal());
  document.querySelector("#emptyNewNoteBtn")?.addEventListener("click", () => openCreateNoteModal());
  document.querySelector("#closeCreateNoteModalBtn")?.addEventListener("click", () => closeCreateNoteModal());
  document.querySelector("#cancelCreateNoteBtn")?.addEventListener("click", () => closeCreateNoteModal());
  document.querySelector("#createNoteModal")?.addEventListener("click", (e) => {
    if (e.target === document.querySelector("#createNoteModal")) closeCreateNoteModal();
  });
  document.querySelector("#createNoteForm")?.addEventListener("submit", (e) => handleCreateNote(e));

  // 搜索与平台筛选
  const searchInput = document.querySelector("#notesSearchInput");
  if (searchInput) {
    searchInput.addEventListener("input", () => {
      if (ctx.state) ctx.state.notesSearchQuery = searchInput.value.trim();
      renderNotesGrid();
    });
  }
  const platformFilter = document.querySelector("#notesPlatformFilter");
  if (platformFilter) {
    platformFilter.addEventListener("change", () => {
      if (ctx.state) ctx.state.notesPlatformFilter = platformFilter.value;
      renderNotesGrid();
    });
  }

  // 工作台顶栏与核心操作
  document.querySelector("#studioBackBtn")?.addEventListener("click", () => {
    ctx.setActiveView("notes-library");
  });

  document.querySelector("#studioCaptureAnchorBtn")?.addEventListener("click", () => {
    captureCurrentTimeForAnchor();
  });

  document.querySelector("#saveAnchorInputBtn")?.addEventListener("click", () => {
    saveQuickAnchor();
  });

  document.querySelector("#cancelAnchorInputBtn")?.addEventListener("click", () => {
    const t = document.querySelector("#newAnchorTitle");
    const n = document.querySelector("#newAnchorNote");
    if (t) t.value = "";
    if (n) n.value = "";
  });

  // 视听时间寻道控制
  document.querySelector("#studioRewind10Btn")?.addEventListener("click", () => {
    seekStudioMedia((ctx.state?.studioCurrentTimeSeconds || 0) - 10);
  });
  document.querySelector("#studioForward10Btn")?.addEventListener("click", () => {
    seekStudioMedia((ctx.state?.studioCurrentTimeSeconds || 0) + 10);
  });
  document.querySelector("#studioManualSeekBtn")?.addEventListener("click", () => {
    const val = document.querySelector("#studioManualSeekInput")?.value;
    if (val) seekStudioMedia(parseSeconds(val));
  });
  document.querySelector("#studioManualSeekInput")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const val = document.querySelector("#studioManualSeekInput")?.value;
      if (val) seekStudioMedia(parseSeconds(val));
    }
  });

  // 随堂全局总结笔记输入
  document.querySelector("#studioGlobalNotes")?.addEventListener("input", () => {
    handleGlobalNotesInput();
  });

  // AI 伴读与 Markdown 导出
  document.querySelector("#studioAiAssistBtn")?.addEventListener("click", () => {
    runStudioAiAssist();
  });
  document.querySelector("#studioExportMdBtn")?.addEventListener("click", () => {
    exportNoteMarkdown(ctx.state?.selectedNoteId);
  });

  // 初始化分屏拖拽手柄
  initStudioSplitDivider();

  // 全局快捷键：Ctrl/Cmd + J 快速打点
  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === "j" || e.key === "J")) {
      if (ctx.state?.activeView === "notes-studio") {
        e.preventDefault();
        captureCurrentTimeForAnchor();
      }
    }
  });
}

export function formatSeconds(totalSeconds) {
  if (totalSeconds === null || totalSeconds === undefined || isNaN(totalSeconds)) return "00:00";
  const sec = Math.floor(Math.max(0, Number(totalSeconds)));
  const hours = Math.floor(sec / 3600);
  const minutes = Math.floor((sec % 3600) / 60);
  const seconds = sec % 60;
  const pad = (n) => String(n).padStart(2, "0");
  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

export function parseSeconds(str) {
  if (!str) return 0;
  const s = String(str).trim();
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  const parts = s.split(":").map(Number);
  if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
    return parts[0] * 60 + parts[1];
  }
  if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  return 0;
}

export function detectMediaEmbed(url, platform) {
  if (!url) return { type: "none" };
  const trimmed = url.trim();

  // Bilibili
  const bvMatch = trimmed.match(/(BV[a-zA-Z0-9]+)/i);
  if (platform === "bilibili" || bvMatch || trimmed.includes("bilibili.com")) {
    const bvid = bvMatch ? bvMatch[1] : "";
    return {
      type: "bilibili",
      bvid,
      iframeUrl: bvid ? `https://player.bilibili.com/player.html?bvid=${bvid}&page=1&high_quality=1&danmaku=0&autoplay=0` : ""
    };
  }

  // YouTube
  const ytMatch = trimmed.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=))([\w-]{11})/i);
  if (platform === "youtube" || ytMatch || trimmed.includes("youtube.com") || trimmed.includes("youtu.be")) {
    const videoId = ytMatch ? ytMatch[1] : "";
    return {
      type: "youtube",
      videoId,
      iframeUrl: videoId ? `https://www.youtube.com/embed/${videoId}?enablejsapi=1&rel=0` : ""
    };
  }

  // 直链视频文件
  if (/\.(mp4|webm|ogg|mov)(\?.*)?$/i.test(trimmed)) {
    return {
      type: "video",
      videoUrl: trimmed
    };
  }

  // 默认为长文/网页模式
  return {
    type: "article",
    articleUrl: trimmed
  };
}

export async function loadNotes(options = {}) {
  try {
    const params = new URLSearchParams();
    if (ctx.state?.notesPlatformFilter && ctx.state.notesPlatformFilter !== "all") {
      params.set("platform", ctx.state.notesPlatformFilter);
    }
    if (ctx.state?.notesSearchQuery) {
      params.set("search", ctx.state.notesSearchQuery);
    }
    const queryStr = params.toString() ? `?${params.toString()}` : "";
    const res = await ctx.api(`/api/notes${queryStr}`);
    if (ctx.state) ctx.state.notes = res.notes || [];
    renderNotesBadge();
    renderNotesGrid();
  } catch (err) {
    if (!options.quiet) ctx.showStatus(`加载知识库失败：${ctx.errorMessage(err)}`, "error");
  }
}

export function renderNotesBadge() {
  const count = ctx.state?.notes ? ctx.state.notes.length : 0;
  const navBadge = document.querySelector("#navNotesCount");
  if (navBadge) navBadge.textContent = count;
  const countBadge = document.querySelector("#notesCountBadge");
  if (countBadge) countBadge.textContent = `共 ${count} 篇笔记`;
}

export function renderNotesGrid() {
  const grid = document.querySelector("#notesGrid");
  const emptyState = document.querySelector("#notesEmptyState");
  if (!grid) return;

  const notesList = ctx.state?.notes || [];
  const filtered = notesList.filter((note) => {
    if (ctx.state?.notesPlatformFilter && ctx.state.notesPlatformFilter !== "all" && note.platform !== ctx.state.notesPlatformFilter) {
      return false;
    }
    if (ctx.state?.notesSearchQuery) {
      const q = ctx.state.notesSearchQuery.toLowerCase();
      const matchTitle = (note.title || "").toLowerCase().includes(q);
      const matchAuthor = (note.author || "").toLowerCase().includes(q);
      const matchSummary = (note.summary || "").toLowerCase().includes(q);
      const matchTags = (note.tags || []).some(t => t.toLowerCase().includes(q));
      if (!matchTitle && !matchAuthor && !matchSummary && !matchTags) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    grid.innerHTML = "";
    if (emptyState) emptyState.hidden = false;
    return;
  }
  if (emptyState) emptyState.hidden = true;

  grid.innerHTML = filtered.map((note) => {
    const platformClass = ["bilibili", "youtube", "article"].includes(note.platform) ? note.platform : "other";
    const platformLabel = {
      bilibili: "B站",
      youtube: "YouTube",
      article: "长文",
      other: "多媒体"
    }[note.platform] || note.platform;

    const tagsHtml = (note.tags || [])
      .map((t) => `<span class="noteTag">${ctx.escapeHtml(t)}</span>`)
      .join("");

    const anchorsCount = note.anchorsCount !== undefined ? note.anchorsCount : (note.anchors ? note.anchors.length : 0);
    const dateFormatted = note.createdAt ? note.createdAt.slice(0, 10) : "";

    return `
      <article class="noteCard" data-note-id="${ctx.escapeHtml(note.id)}">
        <div class="noteCardHead">
          <span class="platformPill ${platformClass}">${ctx.escapeHtml(platformLabel)}</span>
          <span class="noteCardAuthor" title="${ctx.escapeHtml(note.author || '未知作者')}">${ctx.escapeHtml(note.author || '未知作者')}</span>
        </div>
        <h3 class="noteCardTitle" title="${ctx.escapeHtml(note.title)}">${ctx.escapeHtml(note.title)}</h3>
        <p class="noteCardSummary">${ctx.escapeHtml(note.summary || '暂无摘要，进入工作台开启伴读记录。')}</p>
        ${tagsHtml ? `<div class="noteCardTags">${tagsHtml}</div>` : ""}
        <div class="noteCardFooter">
          <div class="noteCardStats">
            <span class="anchorBadge">🏷️ ${anchorsCount} 处打点</span>
            <span>${ctx.escapeHtml(dateFormatted)}</span>
          </div>
          <div class="noteCardActions">
            <button class="secondary compactButton exportNoteBtn" type="button" data-export-id="${ctx.escapeHtml(note.id)}" title="导出 Markdown">
              <svg class="macIcon xs"><use href="#icon-download"></use></svg>
            </button>
            <button class="secondary compactButton deleteNoteBtn" type="button" data-delete-id="${ctx.escapeHtml(note.id)}" title="删除笔记">
              <svg class="macIcon xs"><use href="#icon-trash"></use></svg>
            </button>
            <button class="primary compactButton openStudioBtn" type="button" data-open-id="${ctx.escapeHtml(note.id)}">
              进入工作台
            </button>
          </div>
        </div>
      </article>
    `;
  }).join("");

  grid.querySelectorAll(".openStudioBtn").forEach((btn) => {
    btn.addEventListener("click", () => openNotesStudio(btn.dataset.openId));
  });
  grid.querySelectorAll(".exportNoteBtn").forEach((btn) => {
    btn.addEventListener("click", () => exportNoteMarkdown(btn.dataset.exportId));
  });
  grid.querySelectorAll(".deleteNoteBtn").forEach((btn) => {
    btn.addEventListener("click", () => deleteNoteConfirm(btn.dataset.deleteId));
  });
}

export function openCreateNoteModal() {
  const modal = document.querySelector("#createNoteModal");
  if (!modal) return;
  modal.hidden = false;
  const status = document.querySelector("#createNoteStatus");
  if (status) status.textContent = "";
  document.querySelector("#createNoteForm")?.reset();
  document.querySelector("#createNoteUrl")?.focus();
}

export function closeCreateNoteModal() {
  const modal = document.querySelector("#createNoteModal");
  if (modal) modal.hidden = true;
}

export async function handleCreateNote(e) {
  e.preventDefault();
  const status = document.querySelector("#createNoteStatus");
  if (status) status.textContent = "正在建立笔记...";
  try {
    const url = document.querySelector("#createNoteUrl").value.trim();
    let platform = document.querySelector("#createNotePlatform").value;
    const author = document.querySelector("#createNoteAuthor").value.trim();
    let title = document.querySelector("#createNoteTitle").value.trim();
    const tagsStr = document.querySelector("#createNoteTags").value.trim();
    const summary = document.querySelector("#createNoteSummary").value.trim();

    if (platform === "auto") {
      if (url.includes("bilibili.com") || url.match(/BV[a-zA-Z0-9]+/i)) platform = "bilibili";
      else if (url.includes("youtube.com") || url.includes("youtu.be")) platform = "youtube";
      else platform = "article";
    }

    if (!title) {
      if (platform === "bilibili") {
        const bv = url.match(/(BV[a-zA-Z0-9]+)/i);
        title = bv ? `B站视频 (${bv[1]})` : "B站视听笔记";
      } else if (platform === "youtube") {
        title = "YouTube 视听笔记";
      } else {
        title = "长文阅读笔记";
      }
    }

    const tags = tagsStr ? tagsStr.split(/[,，\s]+/).map(t => t.trim()).filter(Boolean) : [];

    const res = await ctx.api("/api/notes", {
      method: "POST",
      body: {
        title,
        url,
        platform,
        author: author || undefined,
        summary: summary || undefined,
        tags
      }
    });

    closeCreateNoteModal();
    await loadNotes();
    if (res.note && res.note.id) {
      openNotesStudio(res.note.id);
    }
  } catch (err) {
    if (status) status.textContent = `创建失败：${ctx.errorMessage(err)}`;
  }
}

export async function openNotesStudio(noteId) {
  try {
    const res = await ctx.api(`/api/notes/${noteId}`);
    if (ctx.state) {
      ctx.state.currentNote = res.note;
      ctx.state.selectedNoteId = noteId;
      ctx.state.studioCurrentTimeSeconds = 0;
    }

    ctx.setActiveView("notes-studio");

    const titleEl = document.querySelector("#studioTitle");
    const tagEl = document.querySelector("#studioPlatformTag");
    const authorEl = document.querySelector("#studioAuthor");
    const originalLink = document.querySelector("#studioOriginalLink");

    if (titleEl) titleEl.textContent = res.note.title;
    if (tagEl) {
      tagEl.textContent = res.note.platform.toUpperCase();
      tagEl.className = `tagBadge platformPill ${res.note.platform}`;
    }
    if (authorEl) authorEl.textContent = `作者：${res.note.author || "未知"}`;
    if (originalLink) originalLink.href = res.note.url || "#";

    setupStudioMedia(res.note);
    renderAnchorsTimeline();

    const globalNotes = document.querySelector("#studioGlobalNotes");
    if (globalNotes) globalNotes.value = res.note.content || "";

    const aiDetails = document.querySelector("#studioAiDetails");
    if (aiDetails) aiDetails.hidden = true;
    const aiResult = document.querySelector("#studioAiResult");
    if (aiResult) aiResult.innerHTML = "";

    updateStudioCurrentTime(0);
  } catch (err) {
    ctx.showStatus(`打开工作台失败：${ctx.errorMessage(err)}`, "error");
  }
}

function setupStudioMedia(note) {
  const iframe = document.querySelector("#studioIframe");
  const video = document.querySelector("#studioVideoPlayer");
  const reader = document.querySelector("#studioReaderContainer");
  const placeholder = document.querySelector("#studioMediaPlaceholder");
  const readerTitle = document.querySelector("#readerTitle");
  const readerBody = document.querySelector("#studioReaderBody");

  if (iframe) iframe.hidden = true;
  if (video) { video.hidden = true; video.pause(); }
  if (reader) reader.hidden = true;
  if (placeholder) placeholder.hidden = true;

  const embed = detectMediaEmbed(note.url, note.platform);

  if (embed.type === "bilibili" || embed.type === "youtube") {
    if (iframe && embed.iframeUrl) {
      iframe.src = embed.iframeUrl;
      iframe.hidden = false;
    }
  } else if (embed.type === "video") {
    if (video && embed.videoUrl) {
      video.src = embed.videoUrl;
      video.hidden = false;
      video.ontimeupdate = () => {
        updateStudioCurrentTime(video.currentTime, video.duration);
      };
    }
  } else if (embed.type === "article") {
    if (reader) {
      reader.hidden = false;
      if (readerTitle) readerTitle.textContent = note.title;
      if (readerBody) {
        readerBody.innerHTML = `
          <p class="readerLead" style="font-size:15px; color:var(--text-secondary); line-height:1.7;">${ctx.escapeHtml(note.summary || "点击下方按钮在新窗口阅读原文，或在此随读随记录思考与关键概念。")}</p>
          <div class="readerExternalPrompt" style="margin-top:20px; padding:16px; background:var(--bg-app); border-radius:var(--radius-sm); border:1px solid var(--border-subtle);">
            <p style="margin:0 0 10px 0;"><strong>长文伴读提示：</strong> 建议在右侧或左侧屏幕并排打开目标文章，随读随记录核心概念、反思与金句。</p>
            <a href="${ctx.escapeHtml(note.url)}" target="_blank" rel="noopener noreferrer" class="primary compactButton" style="display:inline-flex; align-items:center; gap:4px; text-decoration:none;">在新窗口打开原文 ↗</a>
          </div>
        `;
      }
    }
  } else {
    if (placeholder) placeholder.hidden = false;
  }
}

export function updateStudioCurrentTime(sec, dur) {
  if (ctx.state) ctx.state.studioCurrentTimeSeconds = Math.max(0, Math.floor(sec || 0));
  const timeBadge = document.querySelector("#studioCurrentTimeBadge");
  const inputPill = document.querySelector("#inputAnchorTimePill");
  const durBadge = document.querySelector("#studioDurationBadge");

  const formatted = formatSeconds(ctx.state?.studioCurrentTimeSeconds || 0);
  if (timeBadge) timeBadge.textContent = formatted;
  if (inputPill) inputPill.textContent = `当前打点：${formatted}`;
  if (durBadge && dur && !isNaN(dur)) {
    durBadge.textContent = formatSeconds(dur);
  }
}

export function captureCurrentTimeForAnchor() {
  const video = document.querySelector("#studioVideoPlayer");
  if (video && !video.hidden) {
    updateStudioCurrentTime(video.currentTime, video.duration);
  }
  const titleInput = document.querySelector("#newAnchorTitle");
  if (titleInput) {
    titleInput.focus();
    titleInput.scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

export function seekStudioMedia(targetSeconds) {
  const sec = Math.max(0, Math.floor(targetSeconds));
  updateStudioCurrentTime(sec);

  const video = document.querySelector("#studioVideoPlayer");
  if (video && !video.hidden) {
    video.currentTime = sec;
    video.play();
    return;
  }

  const iframe = document.querySelector("#studioIframe");
  if (iframe && !iframe.hidden) {
    const src = iframe.src;
    try {
      if (src.includes("bilibili.com")) {
        const u = new URL(src, window.location.origin);
        u.searchParams.set("t", sec);
        iframe.src = u.toString();
      } else if (src.includes("youtube.com")) {
        const u = new URL(src, window.location.origin);
        u.searchParams.set("start", sec);
        iframe.src = u.toString();
      }
    } catch {}
  }
}

export function renderAnchorsTimeline() {
  const list = document.querySelector("#anchorsTimelineList");
  const countBadge = document.querySelector("#timelineCountBadge");
  if (!list) return;

  const anchors = (ctx.state?.currentNote?.anchors || []).slice().sort((a, b) => a.timestampSeconds - b.timestampSeconds);
  if (countBadge) countBadge.textContent = `${anchors.length} 条打点`;

  if (anchors.length === 0) {
    list.innerHTML = `
      <div class="timelineEmpty" id="timelineEmpty">
        <span>暂无时间戳打点。在播放时点击顶部“打点笔记 (Ctrl+J)”快速标记关键帧！</span>
      </div>
    `;
    return;
  }

  list.innerHTML = anchors.map((anchor) => {
    const formatted = formatSeconds(anchor.timestampSeconds);
    return `
      <div class="anchorItem" data-anchor-id="${ctx.escapeHtml(anchor.id)}">
        <div class="anchorItemHead">
          <button class="seekBtn" type="button" data-seek-time="${anchor.timestampSeconds}" title="跳转至此时间点播放">
            <span>▶ ${ctx.escapeHtml(formatted)}</span>
          </button>
          <input class="anchorItemTitleInput" value="${ctx.escapeHtml(anchor.title || '')}" placeholder="无标题打点 (点击编辑)" data-anchor-field="title" data-anchor-id="${ctx.escapeHtml(anchor.id)}" />
          <button class="iconButton anchorDeleteBtn" type="button" data-delete-anchor-id="${ctx.escapeHtml(anchor.id)}" title="删除此打点">×</button>
        </div>
        <div class="anchorItemBody">
          <textarea rows="2" placeholder="记录心得、要点或随笔..." data-anchor-field="note" data-anchor-id="${ctx.escapeHtml(anchor.id)}">${ctx.escapeHtml(anchor.note || '')}</textarea>
        </div>
      </div>
    `;
  }).join("");

  list.querySelectorAll(".seekBtn").forEach((btn) => {
    btn.addEventListener("click", () => {
      seekStudioMedia(Number(btn.dataset.seekTime));
    });
  });

  list.querySelectorAll(".anchorDeleteBtn").forEach((btn) => {
    btn.addEventListener("click", () => {
      deleteAnchor(btn.dataset.deleteAnchorId);
    });
  });

  list.querySelectorAll("[data-anchor-field]").forEach((input) => {
    input.addEventListener("input", () => {
      debounceSaveAnchor(input.dataset.anchorId, input.dataset.anchorField, input.value);
    });
  });
}

let anchorDebounceTimers = {};
function debounceSaveAnchor(anchorId, field, value) {
  indicateSaving();
  const key = `${anchorId}_${field}`;
  clearTimeout(anchorDebounceTimers[key]);
  anchorDebounceTimers[key] = setTimeout(async () => {
    try {
      await ctx.api(`/api/notes/${ctx.state?.selectedNoteId}/anchors/${anchorId}`, {
        method: "PATCH",
        body: { [field]: value }
      });
      if (ctx.state?.currentNote && ctx.state.currentNote.anchors) {
        const found = ctx.state.currentNote.anchors.find(a => a.id === anchorId);
        if (found) found[field] = value;
      }
      indicateSaved();
    } catch (err) {
      ctx.showStatus(`保存打点失败：${ctx.errorMessage(err)}`, "error");
    }
  }, 600);
}

export async function deleteAnchor(anchorId) {
  if (!confirm("确认删除此时间戳打点吗？")) return;
  indicateSaving();
  try {
    await ctx.api(`/api/notes/${ctx.state?.selectedNoteId}/anchors/${anchorId}`, {
      method: "DELETE"
    });
    if (ctx.state?.currentNote && ctx.state.currentNote.anchors) {
      ctx.state.currentNote.anchors = ctx.state.currentNote.anchors.filter(a => a.id !== anchorId);
    }
    renderAnchorsTimeline();
    indicateSaved();
  } catch (err) {
    ctx.showStatus(`删除打点失败：${ctx.errorMessage(err)}`, "error");
  }
}

export async function saveQuickAnchor() {
  const titleInput = document.querySelector("#newAnchorTitle");
  const noteInput = document.querySelector("#newAnchorNote");
  const title = (titleInput?.value || "").trim();
  const note = (noteInput?.value || "").trim();
  const timestamp = ctx.state?.studioCurrentTimeSeconds || 0;

  if (!ctx.state?.selectedNoteId) return;
  indicateSaving();
  try {
    const res = await ctx.api(`/api/notes/${ctx.state.selectedNoteId}/anchors`, {
      method: "POST",
      body: {
        timestampSeconds: timestamp,
        title: title || undefined,
        note: note || undefined
      }
    });

    if (ctx.state?.currentNote) {
      if (!ctx.state.currentNote.anchors) ctx.state.currentNote.anchors = [];
      ctx.state.currentNote.anchors.push(res.anchor);
    }

    if (titleInput) titleInput.value = "";
    if (noteInput) noteInput.value = "";
    renderAnchorsTimeline();
    indicateSaved();
  } catch (err) {
    ctx.showStatus(`添加打点失败：${ctx.errorMessage(err)}`, "error");
  }
}

let globalNotesTimer = null;
function handleGlobalNotesInput() {
  indicateSaving();
  clearTimeout(globalNotesTimer);
  globalNotesTimer = setTimeout(async () => {
    if (!ctx.state?.selectedNoteId) return;
    const content = document.querySelector("#studioGlobalNotes")?.value || "";
    try {
      await ctx.api(`/api/notes/${ctx.state.selectedNoteId}`, {
        method: "PATCH",
        body: { content }
      });
      if (ctx.state?.currentNote) ctx.state.currentNote.content = content;
      indicateSaved();
    } catch (err) {
      ctx.showStatus(`保存随堂笔记失败：${ctx.errorMessage(err)}`, "error");
    }
  }, 600);
}

function indicateSaving() {
  const el = document.querySelector("#studioSaveIndicator");
  if (el) {
    el.textContent = "正在保存...";
    el.className = "saveIndicator saving";
  }
}

function indicateSaved() {
  const el = document.querySelector("#studioSaveIndicator");
  if (el) {
    el.textContent = "已自动保存";
    el.className = "saveIndicator saved";
  }
}

export async function runStudioAiAssist() {
  if (!ctx.state?.selectedNoteId) return;
  const details = document.querySelector("#studioAiDetails");
  const loading = document.querySelector("#studioAiLoading");
  const result = document.querySelector("#studioAiResult");

  if (details) {
    details.hidden = false;
    details.open = true;
  }
  if (loading) loading.hidden = false;
  if (result) result.innerHTML = "";

  try {
    const res = await ctx.api(`/api/notes/${ctx.state.selectedNoteId}/ai-assist`, {
      method: "POST"
    });
    if (loading) loading.hidden = true;

    const takeawaysHtml = (res.keyTakeaways || [])
      .map(t => `<li>${ctx.escapeHtml(t)}</li>`)
      .join("");

    const tagsHtml = (res.suggestedTags || [])
      .map(t => `<span class="noteTag">${ctx.escapeHtml(t)}</span>`)
      .join(" ");

    if (result) {
      result.innerHTML = `
        <div class="aiSummaryText">
          <strong>【核心摘要】</strong>
          <p>${ctx.escapeHtml(res.summary || "解析完成。")}</p>
        </div>
        ${takeawaysHtml ? `
          <div class="aiTakeawaysBlock" style="margin-top:10px;">
            <strong>【核心精读要点】</strong>
            <ul class="aiTakeawayList">${takeawaysHtml}</ul>
          </div>
        ` : ""}
        ${tagsHtml ? `
          <div class="aiTagsBlock" style="margin-top:10px;">
            <strong>【推荐知识标签】</strong>
            <div style="margin-top:4px;">${tagsHtml}</div>
          </div>
        ` : ""}
      `;
    }
  } catch (err) {
    if (loading) loading.hidden = true;
    if (result) {
      result.innerHTML = `<span style="color:var(--red);">AI 伴读分析异常：${ctx.escapeHtml(ctx.errorMessage(err))}</span>`;
    }
  }
}

export async function exportNoteMarkdown(noteId) {
  try {
    const id = noteId || ctx.state?.selectedNoteId;
    if (!id) return;
    const res = await fetch(`/api/notes/${id}/export.md`);
    if (!res.ok) throw new Error(`导出失败 (HTTP ${res.status})`);
    const mdText = await res.text();
    const note = ctx.state?.notes?.find(n => n.id === id) || ctx.state?.currentNote || { title: "note" };
    const fileName = `${note.title || "note"}.md`.replace(/[\/\\?%*:|"<>]/g, "_");

    const blob = new Blob([mdText], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    ctx.showStatus("Markdown 笔记已成功导出！", "info");
  } catch (err) {
    ctx.showStatus(`导出失败：${ctx.errorMessage(err)}`, "error");
  }
}

export async function deleteNoteConfirm(noteId) {
  if (!confirm("确定要删除此视听笔记吗？相关的时间戳打点也将一并被移除。")) return;
  try {
    await ctx.api(`/api/notes/${noteId}`, { method: "DELETE" });
    ctx.showStatus("视听笔记已删除", "info");
    await loadNotes();
    if (ctx.state?.selectedNoteId === noteId) {
      ctx.setActiveView("notes-library");
    }
  } catch (err) {
    ctx.showStatus(`删除失败：${ctx.errorMessage(err)}`, "error");
  }
}

export function initStudioSplitDivider() {
  const divider = document.querySelector("#studioSplitDivider");
  const mediaPane = document.querySelector("#studioMediaPane");
  const workspace = document.querySelector("#studioWorkspace");
  if (!divider || !mediaPane || !workspace) return;

  let isDragging = false;

  divider.addEventListener("mousedown", () => {
    isDragging = true;
    divider.classList.add("dragging");
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
  });

  window.addEventListener("mousemove", (e) => {
    if (!isDragging) return;
    const rect = workspace.getBoundingClientRect();
    const offsetX = e.clientX - rect.left;
    const percentage = Math.min(Math.max((offsetX / rect.width) * 100, 25), 75);
    mediaPane.style.width = `${percentage}%`;
  });

  window.addEventListener("mouseup", () => {
    if (isDragging) {
      isDragging = false;
      divider.classList.remove("dragging");
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
    }
  });
}
