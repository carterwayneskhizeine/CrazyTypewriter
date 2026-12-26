// Editor page (multi-page support, Google-Docs-style bottom rail)
export interface EditorPage {
  id: string;
  title: string;
  content: string;
}

// Theme is defined here so components (PageRail) can share it with App.
// 'mesh' is the default: Paper Shaders MeshGradient background that reacts
// to typing (see components/MeshBackground.tsx).
export type ThemeMode = 'mesh' | 'terminal' | 'vscode' | 'modern';

export interface PowerConfig {
  gravity: number;
  particleCount: number;
  baseRadius: number;
  velocity: number;
  life: number;
  shakeIntensity: number;
  spawnHeightOffset: number;
  fontSize: number;
  effectsEnabled: boolean;
  /** Mesh theme gradient palette (4 hex colors), persisted in localStorage */
  meshColors: string[];
  /** Mesh theme editor text color (hex), persisted in localStorage */
  meshTextColor: string;
  /** AI ghost-text completion (DeepSeek FIM via /api/ai/complete, login-gated). Default off. */
  aiComplete: boolean;
  /** Text-to-speech voice id (Edge TTS via /api/tts/speak, login-gated). */
  ttsVoice: string;
}

export enum PowerLevel {
  None = 0,
  Power = 1,
  SuperPower = 2,
  ManyPower = 3
}

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  alpha: number;
  color: string;
  size: number;
  life: number;
  maxLife: number;
}

export interface Coordinates {
  top: number;
  left: number;
  height: number;
}

export interface User {
  id: string;
  name?: string;
  email: string;
}

export interface LoginResponse {
  message?: string;
  user?: User;
}

// Sync types
export interface SyncStatus {
  connected: boolean;
  syncing: boolean;
  lastSyncedAt: Date | null;
  pendingChanges: boolean;
  conflictDetected: boolean;
}

export interface DocumentVersion {
  version: number;
  content: string;
  lastModified: Date;
}

// WhiteNote workspace (send target for messages)
export interface Workspace {
  id: string;
  name: string;
  description?: string | null;
  isDefault?: boolean;
  userId?: string;
  createdAt?: string;
  updatedAt?: string;
}