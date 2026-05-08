import { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs/promises';
import { spawn, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import started from 'electron-squirrel-startup';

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

const createDefaultWorkflow = (): Workflow => {
  const now = new Date().toISOString();

  return {
    id: randomUUID(),
    name: '默认工作流',
    steps: [],
    createdAt: now,
    updatedAt: now,
  };
};

const createDefaultConfig = (): AppConfig => {
  const workflow = createDefaultWorkflow();

  return {
    workflows: [workflow],
    defaultWorkflowId: workflow.id,
    darkMode: true,
  };
};

const defaultConfig: AppConfig = {
  workflows: [],
  darkMode: true,
};

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;

if (started) {
  app.quit();
}

const getFlowsPath = () => path.join(app.getPath('userData'), 'flows.json');

const sendLog = (level: LaunchLog['level'], message: string) => {
  const payload: LaunchLog = {
    level,
    message,
    time: new Date().toLocaleTimeString(),
  };

  mainWindow?.webContents.send('launch-log', payload);
};

const getAssetPath = (...segments: string[]) =>
  path.join(app.isPackaged ? app.getAppPath() : process.cwd(), ...segments);

const createImageFromAsset = (relativePath: string, fallback: () => Electron.NativeImage) => {
  const image = nativeImage.createFromPath(getAssetPath(relativePath));
  return image.isEmpty() ? fallback() : image;
};

const createLauncherImage = (size: number, radius: number) =>
  nativeImage.createFromDataURL(
    `data:image/svg+xml;utf8,${encodeURIComponent(`
      <svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
        <rect width="${size}" height="${size}" rx="${radius}" fill="#111827"/>
        <path d="M${size * 0.3} ${size * 0.7}V${size * 0.3}l${size * 0.38} ${size * 0.2}-${size * 0.38} ${size * 0.2}Z" fill="#5eead4"/>
        <path d="M${size * 0.64} ${size * 0.29}h${size * 0.1}v${size * 0.42}h-${size * 0.1}z" fill="#facc15"/>
      </svg>
    `)}`,
  );

const createTrayImage = () =>
  createImageFromAsset('icon/icons/png/24x24.png', () => createLauncherImage(32, 8));

const createDockImage = () =>
  createImageFromAsset('icon/icons/png/256x256.png', () => createLauncherImage(256, 56));

const setDockIcon = () => {
  if (process.platform === 'darwin' && app.dock) {
    app.dock.setIcon(createDockImage());
  }
};

const createTray = () => {
  if (tray) {
    return;
  }

  tray = new Tray(createTrayImage());
  tray.setToolTip('Game Flow Launcher');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: '显示主窗口',
        click: () => {
          mainWindow?.show();
          mainWindow?.focus();
        },
      },
      {
        label: '一键启动',
        click: () => {
          void launchDefaultWorkflow();
          mainWindow?.show();
        },
      },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]),
  );

  tray.on('click', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
};

const createWindow = () => {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 920,
    minHeight: 620,
    title: 'Game Flow Launcher',
    icon: createDockImage(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(
      path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`),
    );
  }

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    sendLog('error', `界面进程异常退出：${details.reason}`);
  });
  mainWindow.webContents.on('unresponsive', () => {
    sendLog('warning', '界面暂时无响应');
  });

  mainWindow.on('close', (event) => {
    if (isQuitting) {
      return;
    }

    event.preventDefault();
    mainWindow?.hide();
  });
};

const sanitizeWorkflow = (workflow: Partial<Workflow>, fallbackName = '新工作流'): Workflow => {
  const now = new Date().toISOString();
  const steps = Array.isArray(workflow.steps) ? workflow.steps : [];

  return {
    id: workflow.id || randomUUID(),
    name: workflow.name || fallbackName,
    steps: steps.map((step) => ({
      ...step,
      iconDataUrl: getSafeIconDataUrl(step),
    })),
    createdAt: workflow.createdAt || now,
    updatedAt: workflow.updatedAt || now,
  };
};

const normalizeConfig = (input: unknown): AppConfig => {
  const parsed = input as Partial<AppConfig> & {
    name?: string;
    steps?: LauncherStep[];
  };

  if (Array.isArray(parsed.workflows)) {
    const workflows = parsed.workflows.map((workflow, index) =>
      sanitizeWorkflow(workflow, `工作流 ${index + 1}`),
    );
    const fallbackConfig = createDefaultConfig();
    const finalWorkflows = workflows.length > 0 ? workflows : fallbackConfig.workflows;
    const defaultWorkflowExists = finalWorkflows.some(
      (workflow) => workflow.id === parsed.defaultWorkflowId,
    );

    return {
      ...defaultConfig,
      workflows: finalWorkflows,
      defaultWorkflowId: defaultWorkflowExists ? parsed.defaultWorkflowId : finalWorkflows[0].id,
      darkMode: typeof parsed.darkMode === 'boolean' ? parsed.darkMode : true,
    };
  }

  if (Array.isArray(parsed.steps) || parsed.name) {
    const workflow = sanitizeWorkflow({
      name: parsed.name || '默认工作流',
      steps: parsed.steps || [],
    });

    return {
      workflows: [workflow],
      defaultWorkflowId: workflow.id,
      darkMode: typeof parsed.darkMode === 'boolean' ? parsed.darkMode : true,
    };
  }

  return createDefaultConfig();
};

const loadConfig = async (): Promise<AppConfig> => {
  try {
    const raw = await fs.readFile(getFlowsPath(), 'utf8');
    return normalizeConfig(JSON.parse(raw));
  } catch {
    return createDefaultConfig();
  }
};

const saveConfig = async (config: AppConfig) => {
  const safeConfig = normalizeConfig(config);

  await fs.mkdir(path.dirname(getFlowsPath()), { recursive: true });
  await fs.writeFile(getFlowsPath(), JSON.stringify(safeConfig, null, 2), 'utf8');
  return { ok: true, path: getFlowsPath() };
};

const resolveShortcut = (filePath: string) => {
  if (process.platform !== 'win32' || path.extname(filePath).toLowerCase() !== '.lnk') {
    return { target: filePath, args: '' };
  }

  try {
    const shortcut = shell.readShortcutLink(filePath);
    return {
      target: shortcut.target || filePath,
      args: shortcut.args || '',
    };
  } catch {
    return { target: filePath, args: '' };
  }
};

const normalizeInputPath = (filePath: string) =>
  filePath.trim().replace(/^["']|["']$/g, '');

const createFallbackAppIconDataUrl = (label: string) => {
  const initials = escapeSvgText(label.slice(0, 2).toUpperCase() || 'APP');

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`
    <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
      <rect width="64" height="64" rx="14" fill="#202631"/>
      <path d="M20 45V19l25 13-25 13Z" fill="#5eead4"/>
      <text x="32" y="56" text-anchor="middle" font-family="Arial, sans-serif" font-size="9" fill="#f4f7fb">${initials}</text>
    </svg>
  `)}`;
};

const isUsableIconDataUrl = (iconDataUrl?: string) =>
  typeof iconDataUrl === 'string' &&
  iconDataUrl.length > 80 &&
  iconDataUrl.length < 250_000 &&
  iconDataUrl !== 'data:image/png;base64,';

const getSafeIconDataUrl = (step: LauncherStep) =>
  isUsableIconDataUrl(step.iconDataUrl)
    ? step.iconDataUrl
    : createFallbackAppIconDataUrl(step.appName || step.stepName || 'APP');

const escapeSvgText = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');

const createFallbackAppIcon = (label: string) => {
  return nativeImage.createFromDataURL(createFallbackAppIconDataUrl(label));
};

const getSafeFileIcon = async (filePath: string, appName: string) => {
  const fallbackIcon = createFallbackAppIcon(appName);

  if (process.platform === 'darwin' && path.extname(filePath).toLowerCase() === '.app') {
    return createFallbackAppIconDataUrl(appName);
  }

  try {
    const icon = await app.getFileIcon(filePath, { size: 'normal' });
    const iconDataUrl = icon.resize({ width: 48, height: 48, quality: 'best' }).toDataURL();
    return isUsableIconDataUrl(iconDataUrl) ? iconDataUrl : createFallbackAppIconDataUrl(appName);
  } catch {
    return fallbackIcon.toDataURL() || createFallbackAppIconDataUrl(appName);
  }
};

const inspectFile = async (filePath: string): Promise<LauncherStep> => {
  const normalizedPath = normalizeInputPath(filePath);

  if (!normalizedPath) {
    throw new Error('应用路径不能为空');
  }

  await fs.stat(normalizedPath);

  const shortcut = resolveShortcut(normalizedPath);
  const resolvedPath = shortcut.target;
  const appName = path.basename(resolvedPath, path.extname(resolvedPath));
  const iconDataUrl = await getSafeFileIcon(resolvedPath, appName);

  return {
    id: randomUUID(),
    appPath: normalizedPath,
    resolvedPath,
    appName,
    stepName: appName,
    args: shortcut.args,
    delaySeconds: 0,
    iconDataUrl,
  };
};

const parseArgs = (input: string) => {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;

  for (const char of input.trim()) {
    if ((char === '"' || char === "'") && quote === null) {
      quote = char;
      continue;
    }

    if (char === quote) {
      quote = null;
      continue;
    }

    if (char === ' ' && quote === null) {
      if (current) {
        args.push(current);
        current = '';
      }
      continue;
    }

    current += char;
  }

  if (current) {
    args.push(current);
  }

  return args;
};

const wait = (milliseconds: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

const isProcessRunning = async (executablePath: string) => {
  const processName = path.basename(executablePath);
  const unixName = path.basename(executablePath, path.extname(executablePath));

  return new Promise<boolean>((resolve) => {
    if (process.platform === 'win32') {
      execFile('tasklist', ['/FI', `IMAGENAME eq ${processName}`], (error, stdout) => {
        resolve(!error && stdout.toLowerCase().includes(processName.toLowerCase()));
      });
      return;
    }

    execFile('pgrep', ['-x', unixName], (error) => {
      resolve(!error);
    });
  });
};

const spawnDetached = (command: string, args: string[], cwd?: string) => {
  const child = spawn(command, args, {
    detached: true,
    stdio: 'ignore',
    cwd,
  });

  child.unref();
};

const openTarget = async (target: string, args: string[]) => {
  if (process.platform === 'darwin' && path.extname(target).toLowerCase() === '.app') {
    spawnDetached('open', args.length > 0 ? [target, '--args', ...args] : [target]);
    return;
  }

  spawnDetached(target, args, path.dirname(target));
};

const launchStep = async (step: LauncherStep, index: number) => {
  const target = step.resolvedPath || step.appPath;

  if (!target) {
    sendLog('warning', `步骤 ${index + 1} 为空，已跳过`);
    return;
  }

  if (step.delaySeconds > 0) {
    sendLog('info', `等待 ${step.delaySeconds} 秒后启动 ${step.stepName}`);
    await wait(step.delaySeconds * 1000);
  }

  const running = await isProcessRunning(target);
  if (running) {
    sendLog('warning', `${step.appName} 已在运行，跳过启动`);
    return;
  }

  try {
    const args = parseArgs(step.args);
    await openTarget(target, args);
    sendLog('success', `已启动 ${step.stepName || step.appName}`);
  } catch (error) {
    sendLog(
      'error',
      `启动 ${step.stepName || step.appName} 失败：${error instanceof Error ? error.message : String(error)}`,
    );
  }
};

const launchWorkflow = async (workflow: Workflow) => {
  const runnableSteps = workflow.steps.filter((step) => step.appPath || step.resolvedPath);

  if (runnableSteps.length === 0) {
    sendLog('warning', `工作流「${workflow.name}」没有可启动的步骤`);
    return { ok: false };
  }

  sendLog('info', `开始启动工作流：${workflow.name}`);

  for (const [index, step] of runnableSteps.entries()) {
    await launchStep(step, index);
  }

  sendLog('success', `工作流「${workflow.name}」执行完成`);
  return { ok: true };
};

const launchDefaultWorkflow = async () => {
  const config = await loadConfig();
  const workflow =
    config.workflows.find((item) => item.id === config.defaultWorkflowId) || config.workflows[0];

  if (!workflow) {
    sendLog('warning', '还没有可启动的工作流');
    return { ok: false };
  }

  return launchWorkflow(workflow);
};

app.on('ready', () => {
  setDockIcon();
  createWindow();
  createTray();
});

app.on('open-file', (event) => {
  event.preventDefault();
});

app.on('before-quit', () => {
  isQuitting = true;
});

app.on('window-all-closed', () => undefined);

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  } else {
    mainWindow?.show();
  }
});

ipcMain.handle('config:load', loadConfig);
ipcMain.handle('config:save', (_event, config: AppConfig) => saveConfig(config));
ipcMain.handle('file:inspect', (_event, filePath: string) => inspectFile(filePath));
ipcMain.handle('workflow:launch', (_event, workflow: Workflow) => launchWorkflow(workflow));
ipcMain.handle('workflow:launch-default', launchDefaultWorkflow);
