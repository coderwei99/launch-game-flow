import './index.css';

type LauncherStep = {
  id: string;
  appPath: string;
  resolvedPath?: string;
  appName: string;
  stepName: string;
  args: string;
  delaySeconds: number;
  iconDataUrl?: string;
};

type Workflow = {
  id: string;
  name: string;
  steps: LauncherStep[];
  createdAt: string;
  updatedAt: string;
};

type AppConfig = {
  workflows: Workflow[];
  defaultWorkflowId?: string;
  darkMode: boolean;
};

type LaunchLog = {
  level: 'info' | 'success' | 'warning' | 'error';
  message: string;
  time: string;
};

type LauncherApi = {
  getPathForFile: (file: File) => string;
  inspectFile: (filePath: string) => Promise<LauncherStep>;
  loadConfig: () => Promise<AppConfig>;
  saveConfig: (config: AppConfig) => Promise<{ ok: boolean; path: string }>;
  launchWorkflow: (workflow: Workflow) => Promise<{ ok: boolean }>;
  launchDefaultWorkflow: () => Promise<{ ok: boolean }>;
  onLaunchLog: (callback: (log: LaunchLog) => void) => () => void;
};

declare global {
  interface Window {
    launcher: LauncherApi;
  }
}

const createWorkflow = (name?: string): Workflow => {
  const now = new Date().toISOString();

  return {
    id: crypto.randomUUID(),
    name: name || '新工作流',
    steps: [],
    createdAt: now,
    updatedAt: now,
  };
};

const firstWorkflow = createWorkflow('默认工作流');

let config: AppConfig = {
  workflows: [firstWorkflow],
  defaultWorkflowId: firstWorkflow.id,
  darkMode: true,
};
let selectedWorkflowId: string | null = null;
let logs: LaunchLog[] = [];
let activeDropStepId: string | null = null;
let saveTimer: number | undefined;

const app = document.querySelector<HTMLDivElement>('#app');

if (!app) {
  throw new Error('Missing #app root');
}

const currentWorkflow = () =>
  config.workflows.find((workflow) => workflow.id === selectedWorkflowId) || null;

const createEmptyStep = (): LauncherStep => ({
  id: crypto.randomUUID(),
  appPath: '',
  appName: '等待拖拽程序',
  stepName: '新启动步骤',
  args: '',
  delaySeconds: 0,
});

const escapeHtml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');

const formatPath = (step: LauncherStep) => step.resolvedPath || step.appPath || '拖拽 .exe / .lnk / .app 到这里';

const updateWorkflow = (workflowId: string, updater: (workflow: Workflow) => Workflow) => {
  config = {
    ...config,
    workflows: config.workflows.map((workflow) =>
      workflow.id === workflowId
        ? updater({ ...workflow, updatedAt: new Date().toISOString() })
        : workflow,
    ),
  };
};

const renderStatus = (text: string) => {
  const status = document.querySelector<HTMLSpanElement>('[data-status]');
  if (status) {
    status.textContent = text;
  }
};

const appendLog = (log: LaunchLog) => {
  logs = [log, ...logs].slice(0, 120);
  renderLogs();
};

const scheduleSave = () => {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(async () => {
    try {
      await window.launcher.saveConfig(config);
      renderStatus('已自动保存');
    } catch (error) {
      renderStatus('保存失败');
      appendLog({
        level: 'error',
        message: `自动保存失败：${error instanceof Error ? error.message : String(error)}`,
        time: new Date().toLocaleTimeString(),
      });
    }
  }, 350);
};

const setConfig = (nextConfig: AppConfig, shouldSave = true) => {
  config = nextConfig;
  document.documentElement.dataset.theme = config.darkMode ? 'dark' : 'light';

  if (selectedWorkflowId && !currentWorkflow()) {
    selectedWorkflowId = null;
  }

  render();

  if (shouldSave) {
    scheduleSave();
  }
};

const saveNow = async () => {
  await window.launcher.saveConfig(config);
  renderStatus('已保存');
};

const addInspectedSteps = (inspected: LauncherStep[], targetStepId?: string) => {
  const workflow = currentWorkflow();
  if (!workflow) {
    appendLog({ level: 'warning', message: '请先选择一个工作流', time: new Date().toLocaleTimeString() });
    return;
  }

  const nextSteps = [...workflow.steps];

  if (targetStepId) {
    const targetIndex = nextSteps.findIndex((step) => step.id === targetStepId);
    if (targetIndex >= 0) {
      nextSteps.splice(targetIndex, 1, inspected[0]);
      nextSteps.splice(targetIndex + 1, 0, ...inspected.slice(1));
    }
  } else {
    const firstEmptyIndex = nextSteps.findIndex((step) => !step.appPath);
    if (firstEmptyIndex >= 0) {
      nextSteps.splice(firstEmptyIndex, 1, inspected[0]);
      nextSteps.splice(firstEmptyIndex + 1, 0, ...inspected.slice(1));
    } else {
      nextSteps.push(...inspected);
    }
  }

  updateWorkflow(workflow.id, (item) => ({ ...item, steps: nextSteps }));
  setConfig(config);
  appendLog({
    level: 'success',
    message: `已添加到「${workflow.name}」：${inspected.map((step) => step.appName).join('、')}`,
    time: new Date().toLocaleTimeString(),
  });
};

const inspectFiles = async (files: FileList | File[], targetStepId?: string) => {
  const inspected: LauncherStep[] = [];

  for (const file of Array.from(files)) {
    try {
      const filePath = window.launcher.getPathForFile(file);
      if (filePath) {
        inspected.push(await window.launcher.inspectFile(filePath));
      }
    } catch (error) {
      appendLog({
        level: 'error',
        message: `识别拖拽文件失败：${error instanceof Error ? error.message : String(error)}`,
        time: new Date().toLocaleTimeString(),
      });
    }
  }

  if (inspected.length === 0) {
    appendLog({ level: 'warning', message: '未识别到可用的本地程序文件', time: new Date().toLocaleTimeString() });
    return;
  }

  addInspectedSteps(inspected, targetStepId);
};

const inspectPath = async (rawPath: string, targetStepId?: string) => {
  const filePath = rawPath.trim().replace(/^["']|["']$/g, '');

  if (!filePath) {
    appendLog({ level: 'warning', message: '请输入应用路径', time: new Date().toLocaleTimeString() });
    return;
  }

  try {
    addInspectedSteps([await window.launcher.inspectFile(filePath)], targetStepId);
  } catch (error) {
    appendLog({
      level: 'error',
      message: `添加路径失败：${error instanceof Error ? error.message : String(error)}`,
      time: new Date().toLocaleTimeString(),
    });
  }
};

const moveStep = (sourceId: string, targetId: string) => {
  const workflow = currentWorkflow();
  if (!workflow || sourceId === targetId) {
    return;
  }

  const sourceIndex = workflow.steps.findIndex((step) => step.id === sourceId);
  const targetIndex = workflow.steps.findIndex((step) => step.id === targetId);

  if (sourceIndex < 0 || targetIndex < 0) {
    return;
  }

  const nextSteps = [...workflow.steps];
  const [source] = nextSteps.splice(sourceIndex, 1);
  nextSteps.splice(targetIndex, 0, source);
  updateWorkflow(workflow.id, (item) => ({ ...item, steps: nextSteps }));
  setConfig(config);
};

const getStepIdFromEvent = (event: DragEvent) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) {
    return undefined;
  }

  return target.closest<HTMLElement>('[data-step-id]')?.dataset.stepId;
};

const deleteStep = (id: string) => {
  const workflow = currentWorkflow();
  if (!workflow) {
    return;
  }

  updateWorkflow(workflow.id, (item) => ({
    ...item,
    steps: item.steps.filter((step) => step.id !== id),
  }));
  setConfig(config);
};

const addWorkflow = () => {
  const workflow = createWorkflow(`工作流 ${config.workflows.length + 1}`);
  setConfig({
    ...config,
    workflows: [...config.workflows, workflow],
    defaultWorkflowId: config.defaultWorkflowId || workflow.id,
  });
  selectedWorkflowId = workflow.id;
  render();
};

const deleteWorkflow = (workflowId: string) => {
  if (config.workflows.length <= 1) {
    appendLog({ level: 'warning', message: '至少保留一个工作流', time: new Date().toLocaleTimeString() });
    return;
  }

  const nextWorkflows = config.workflows.filter((workflow) => workflow.id !== workflowId);
  setConfig({
    ...config,
    workflows: nextWorkflows,
    defaultWorkflowId:
      config.defaultWorkflowId === workflowId ? nextWorkflows[0]?.id : config.defaultWorkflowId,
  });
};

const renderWorkflowCard = (workflow: Workflow) => {
  const isDefault = workflow.id === config.defaultWorkflowId;
  const appNames = workflow.steps
    .filter((step) => step.appPath || step.resolvedPath)
    .slice(0, 4)
    .map((step) => step.appName)
    .join('、');

  return `
    <article class="workflow-card ${isDefault ? 'is-default' : ''}">
      <div class="workflow-card-main">
        <div>
          <h2>${escapeHtml(workflow.name)}</h2>
          <p>${workflow.steps.length} 个步骤${appNames ? ` · ${escapeHtml(appNames)}` : ''}</p>
        </div>
        ${isDefault ? '<span class="default-badge">默认</span>' : ''}
      </div>
      <div class="workflow-actions">
        <button class="secondary-button" data-edit-workflow="${workflow.id}" type="button">编辑</button>
        <button class="secondary-button" data-launch-workflow="${workflow.id}" type="button">启动</button>
        <button class="secondary-button" data-default-workflow="${workflow.id}" type="button" ${isDefault ? 'disabled' : ''}>设为默认</button>
        <button class="icon-button danger" data-delete-workflow="${workflow.id}" type="button" title="删除工作流" aria-label="删除工作流">×</button>
      </div>
    </article>
  `;
};

const renderHome = () => `
  <section class="home-panel">
    <div class="home-heading">
      <div>
        <h1>工作流</h1>
        <p>托盘的一键启动会执行默认工作流。</p>
      </div>
      <button class="launch-button" data-add-workflow type="button">新建工作流</button>
    </div>
    <div class="workflow-list">
      ${config.workflows.map(renderWorkflowCard).join('')}
    </div>
  </section>
`;

const renderStep = (step: LauncherStep, index: number) => `
  <article class="step-card ${activeDropStepId === step.id ? 'is-drop-target' : ''}" data-step-id="${step.id}" draggable="true">
    <div class="step-index">
      <span>${index + 1}</span>
      <button class="icon-button drag-handle" type="button" title="拖拽排序" aria-label="拖拽排序">↕</button>
    </div>
    <div class="app-icon">
      ${
        step.iconDataUrl
          ? `<img src="${step.iconDataUrl}" alt="" />`
          : '<div class="icon-placeholder">+</div>'
      }
    </div>
    <div class="step-body">
      <div class="step-heading">
        <input data-field="stepName" data-id="${step.id}" value="${escapeHtml(step.stepName)}" aria-label="步骤名称" />
        <button class="icon-button danger" data-delete="${step.id}" type="button" title="删除步骤" aria-label="删除步骤">×</button>
      </div>
      <div class="app-name">${escapeHtml(step.appName)}</div>
      <div class="path-line" title="${escapeHtml(formatPath(step))}">${escapeHtml(formatPath(step))}</div>
      <div class="step-fields">
        <label>
          <span>启动参数</span>
          <input data-field="args" data-id="${step.id}" value="${escapeHtml(step.args)}" placeholder="-fullscreen -skipIntro" />
        </label>
        <label>
          <span>延时</span>
          <input class="delay-input" data-field="delaySeconds" data-id="${step.id}" type="number" min="0" max="999" value="${step.delaySeconds}" />
        </label>
      </div>
    </div>
  </article>
`;

const renderEditor = (workflow: Workflow) => `
  <section class="flow-panel">
    <div class="drop-zone" data-global-drop>
      <div>
        <strong>拖拽程序到这里</strong>
        <span>支持 macOS 应用和 Windows 10/11 的 .exe、.lnk，也可以直接拖到某个步骤卡片</span>
        <form class="path-form" data-path-form>
          <input data-path-input placeholder="/Applications/Steam.app 或 C:\\Program Files\\Game\\game.exe" aria-label="手动输入应用路径" />
          <button class="secondary-button" type="submit">添加路径</button>
        </form>
      </div>
      <button class="secondary-button" data-add-step type="button">添加下一步</button>
    </div>

    <div class="steps-list" data-steps>
      ${
        workflow.steps.length === 0
          ? '<div class="empty-state">还没有启动步骤，拖入第一个游戏或辅助工具开始编排。</div>'
          : workflow.steps.map(renderStep).join('')
      }
    </div>
  </section>
`;

const renderLogs = () => {
  const panel = document.querySelector<HTMLDivElement>('[data-log-list]');
  if (!panel) {
    return;
  }

  panel.innerHTML =
    logs.length === 0
      ? '<div class="empty-log">启动日志会显示在这里</div>'
      : logs
          .map(
            (log) => `
              <div class="log-row ${log.level}">
                <span>${log.time}</span>
                <strong>${log.level}</strong>
                <p>${escapeHtml(log.message)}</p>
              </div>
            `,
          )
          .join('');
};

const render = () => {
  const workflow = currentWorkflow();
  const title = workflow ? workflow.name : '工作流';

  app.innerHTML = `
    <div class="app-shell">
      <header class="topbar">
        <div class="flow-title">
          ${workflow ? '<button class="icon-button" data-back-home type="button" title="返回工作流列表" aria-label="返回工作流列表">←</button>' : '<span class="brand-mark">▶</span>'}
          ${
            workflow
              ? `<input class="flow-name" data-workflow-name value="${escapeHtml(title)}" aria-label="工作流名称" />`
              : '<h1 class="app-title">Game Flow Launcher</h1>'
          }
        </div>
        <div class="top-actions">
          <span class="save-status" data-status>已就绪</span>
          <label class="theme-toggle" title="深色模式">
            <input data-theme-toggle type="checkbox" ${config.darkMode ? 'checked' : ''} />
            <span>深色</span>
          </label>
          ${
            workflow
              ? `<button class="secondary-button" data-mark-default type="button">${workflow.id === config.defaultWorkflowId ? '默认工作流' : '设为默认'}</button>`
              : ''
          }
          <button class="secondary-button" data-save type="button">保存</button>
          <button class="launch-button" data-launch type="button">${workflow ? '启动此工作流' : '启动默认工作流'}</button>
        </div>
      </header>

      <main class="workspace">
        ${workflow ? renderEditor(workflow) : renderHome()}
        <aside class="log-panel">
          <div class="panel-heading">
            <h2>实时日志</h2>
            <button class="icon-button" data-clear-logs type="button" title="清空日志" aria-label="清空日志">⌫</button>
          </div>
          <div class="log-list" data-log-list></div>
        </aside>
      </main>
    </div>
  `;

  bindEvents();
  renderLogs();
};

const bindEvents = () => {
  const workflow = currentWorkflow();

  document.querySelector<HTMLButtonElement>('[data-back-home]')?.addEventListener('click', () => {
    selectedWorkflowId = null;
    render();
  });

  document.querySelector<HTMLInputElement>('[data-workflow-name]')?.addEventListener('input', (event) => {
    if (!workflow) {
      return;
    }

    updateWorkflow(workflow.id, (item) => ({
      ...item,
      name: (event.target as HTMLInputElement).value,
    }));
    scheduleSave();
  });

  document.querySelector<HTMLInputElement>('[data-theme-toggle]')?.addEventListener('change', (event) => {
    setConfig({ ...config, darkMode: (event.target as HTMLInputElement).checked });
  });

  document.querySelector<HTMLButtonElement>('[data-save]')?.addEventListener('click', async () => {
    try {
      await saveNow();
    } catch (error) {
      renderStatus('保存失败');
      appendLog({
        level: 'error',
        message: `保存失败：${error instanceof Error ? error.message : String(error)}`,
        time: new Date().toLocaleTimeString(),
      });
    }
  });

  document.querySelector<HTMLButtonElement>('[data-launch]')?.addEventListener('click', () => {
    if (workflow) {
      void window.launcher.launchWorkflow(workflow);
      return;
    }

    void window.launcher.launchDefaultWorkflow();
  });

  document.querySelector<HTMLButtonElement>('[data-mark-default]')?.addEventListener('click', () => {
    if (workflow) {
      setConfig({ ...config, defaultWorkflowId: workflow.id });
    }
  });

  document.querySelector<HTMLButtonElement>('[data-add-workflow]')?.addEventListener('click', addWorkflow);

  document.querySelectorAll<HTMLButtonElement>('[data-edit-workflow]').forEach((button) => {
    button.addEventListener('click', () => {
      selectedWorkflowId = button.dataset.editWorkflow || null;
      render();
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-launch-workflow]').forEach((button) => {
    button.addEventListener('click', () => {
      const target = config.workflows.find((item) => item.id === button.dataset.launchWorkflow);
      if (target) {
        void window.launcher.launchWorkflow(target);
      }
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-default-workflow]').forEach((button) => {
    button.addEventListener('click', () => {
      setConfig({ ...config, defaultWorkflowId: button.dataset.defaultWorkflow });
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-delete-workflow]').forEach((button) => {
    button.addEventListener('click', () => deleteWorkflow(button.dataset.deleteWorkflow || ''));
  });

  document.querySelector<HTMLButtonElement>('[data-add-step]')?.addEventListener('click', () => {
    if (!workflow) {
      return;
    }

    updateWorkflow(workflow.id, (item) => ({ ...item, steps: [...item.steps, createEmptyStep()] }));
    setConfig(config);
  });

  document.querySelector<HTMLFormElement>('[data-path-form]')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const input = document.querySelector<HTMLInputElement>('[data-path-input]');
    const value = input?.value || '';
    void inspectPath(value).then(() => {
      if (input) {
        input.value = '';
      }
    });
  });

  document.querySelector<HTMLButtonElement>('[data-clear-logs]')?.addEventListener('click', () => {
    logs = [];
    renderLogs();
  });

  document.querySelectorAll<HTMLInputElement>('[data-field]').forEach((input) => {
    input.addEventListener('input', (event) => {
      const activeWorkflow = currentWorkflow();
      if (!activeWorkflow) {
        return;
      }

      const target = event.target as HTMLInputElement;
      const field = target.dataset.field as keyof LauncherStep;
      const value = field === 'delaySeconds' ? Math.max(0, Number(target.value || 0)) : target.value;
      updateWorkflow(activeWorkflow.id, (item) => ({
        ...item,
        steps: item.steps.map((step) =>
          step.id === target.dataset.id ? { ...step, [field]: value } : step,
        ),
      }));
      scheduleSave();
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-delete]').forEach((button) => {
    button.addEventListener('click', () => deleteStep(button.dataset.delete || ''));
  });

  document.querySelectorAll<HTMLElement>('[data-step-id]').forEach((card) => {
    card.addEventListener('dragstart', (event) => {
      event.dataTransfer?.setData('application/x-step-id', card.dataset.stepId || '');
    });
    card.addEventListener('dragenter', () => {
      activeDropStepId = card.dataset.stepId || null;
      card.classList.add('is-drop-target');
    });
    card.addEventListener('dragleave', () => {
      activeDropStepId = null;
      card.classList.remove('is-drop-target');
    });
    card.addEventListener('dragover', (event) => {
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'copy';
      }
    });
    card.addEventListener('drop', (event) => event.preventDefault());
  });

  document.querySelector<HTMLElement>('[data-global-drop]')?.addEventListener('drop', (event) =>
    event.preventDefault(),
  );

  document.querySelector<HTMLElement>('[data-global-drop]')?.addEventListener('dragover', (event) => {
    event.preventDefault();
  });
};

window.addEventListener(
  'dragover',
  (event) => {
    event.preventDefault();
  },
  { capture: true },
);

window.addEventListener(
  'drop',
  (event) => {
    event.preventDefault();
    event.stopPropagation();

    if (!currentWorkflow()) {
      appendLog({ level: 'warning', message: '请先进入一个工作流再添加启动步骤', time: new Date().toLocaleTimeString() });
      return;
    }

    activeDropStepId = null;
    const targetStepId = getStepIdFromEvent(event);
    const sourceStepId = event.dataTransfer?.getData('application/x-step-id');

    if (sourceStepId && targetStepId) {
      moveStep(sourceStepId, targetStepId);
      return;
    }

    if (event.dataTransfer?.files.length) {
      void inspectFiles(event.dataTransfer.files, targetStepId);
    }
  },
  { capture: true },
);

window.launcher.onLaunchLog(appendLog);

window.addEventListener('error', (event) => {
  appendLog({
    level: 'error',
    message: `界面错误：${event.message}`,
    time: new Date().toLocaleTimeString(),
  });
});

window.addEventListener('unhandledrejection', (event) => {
  appendLog({
    level: 'error',
    message: `异步错误：${event.reason instanceof Error ? event.reason.message : String(event.reason)}`,
    time: new Date().toLocaleTimeString(),
  });
});

void window.launcher
  .loadConfig()
  .then((loadedConfig) => {
    setConfig(loadedConfig, false);
    appendLog({ level: 'info', message: '配置已加载', time: new Date().toLocaleTimeString() });
  })
  .catch((error) => {
    appendLog({
      level: 'error',
      message: `配置加载失败：${error instanceof Error ? error.message : String(error)}`,
      time: new Date().toLocaleTimeString(),
    });
  });
