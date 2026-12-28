import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import { Settings, Zap, Flame, Crown, RefreshCcw, X, Eye, Edit, Copy, Check, Monitor, Terminal, Send, CheckCircle2, AlertCircle, Github, Sun, Lock, Undo, FolderKanban, ChevronDown, Sparkles, Volume2, Pause, Play, SkipBack, SkipForward, FastForward } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import rehypeHighlight from 'rehype-highlight';
import { MermaidDiagram } from './components/MermaidDiagram';
import { PageRail } from './components/PageRail';
import { getCaretCoordinates } from './utils/caret';
import {
  createPage,
  firstPage,
  loadLocalPages,
  MAX_PAGES,
  nextDefaultTitle,
  parsePagesEnvelope,
  saveLocalPages,
  serializePages,
} from './utils/pages';
import { PowerConfig, Particle, PowerLevel, User, SyncStatus, EditorPage, ThemeMode } from './types';
import { MeshBackground, MESH_DEFAULT_COLORS } from './components/MeshBackground';
import { useSync } from './hooks/useSync';
import { useWorkspaces } from './hooks/useWorkspaces';
import { useAiComplete } from './hooks/useAiComplete';
import { useTts, TTS_VOICES, DEFAULT_TTS_VOICE } from './hooks/useTts';
import { followSpeech, highlightSpeechInPreview } from './utils/ttsPreview';

// Sanitizer for the markdown preview: rehype-raw parses typed/pasted HTML
// into real elements, so everything must pass this schema before rendering
// (script/iframe/srcdoc/event handlers/styles are dropped; code-fence
// language-* classes survive for mermaid detection + rehype-highlight, which
// runs AFTER sanitize so its own hljs-* classes are never stripped).
const markdownSanitizeSchema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    code: [['className', /^language-./, 'math-inline', 'math-display']],
  },
};

// Default Configurations
const DEFAULT_CONFIG: PowerConfig = {
  gravity: 0.8,
  particleCount: 12,
  baseRadius: 2,
  velocity: 5,
  life: 50,
  shakeIntensity: 5,
  spawnHeightOffset: 5,
  fontSize: 16,
  effectsEnabled: true,
  meshColors: [...MESH_DEFAULT_COLORS],
  meshTextColor: '#9fd8ff',
  aiComplete: false,
  ttsVoice: DEFAULT_TTS_VOICE,
};

// localStorage is untrusted input: only accept an array of four #rrggbb
// strings, anything else falls back to the default palette
const sanitizeMeshColors = (v: unknown): string[] =>
  Array.isArray(v) && v.length === 4 && v.every((c) => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c))
    ? (v as string[]).map((c) => c.toUpperCase())
    : [...MESH_DEFAULT_COLORS];

// Same for the single editor text color
const sanitizeHexColor = (v: unknown, fallback: string): string =>
  typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v.toUpperCase() : fallback;

// Colors for different levels - Terminal Electronic Blue CRT Theme
const TERMINAL_LEVEL_COLORS = {
  [PowerLevel.None]: ['#00719a', '#00bfff'], // Dim blue
  [PowerLevel.Power]: ['#00bfff', '#4fc8ff', '#7fdbff', '#bae8ff'], // Blue gradient
  [PowerLevel.SuperPower]: ['#7fdbff', '#9fe4ff', '#bae8ff', '#d6f4ff'], // Bright blue
  [PowerLevel.ManyPower]: ['#00bfff', '#7fdbff', '#bae8ff', '#d6f4ff', '#ffffff'], // Intense blue/white
};

// Colors for different levels - Mesh (Paper Shaders MeshGradient) Theme
const MESH_LEVEL_COLORS = {
  [PowerLevel.None]: ['#3d8fc4', '#5e88a8'], // Dim ice blue
  [PowerLevel.Power]: ['#5ec8ff', '#8fd8ff', '#3d7fff', '#8f7dff'], // Ice blue/violet
  [PowerLevel.SuperPower]: ['#8fd8ff', '#a3e4ff', '#c2e9ff', '#d6f4ff'], // Bright ice
  [PowerLevel.ManyPower]: ['#5ec8ff', '#a3e4ff', '#d6f4ff', '#ffffff'], // Intense ice/white
};

// Colors for different levels - VS Code Blue Theme
const VSCODE_LEVEL_COLORS = {
  [PowerLevel.None]: ['#424242', '#555555'], // Dim Gray
  [PowerLevel.Power]: ['#007acc', '#1a9fff', '#3794ff', '#4fc3f7'], // Blue shades
  [PowerLevel.SuperPower]: ['#1a9fff', '#4fc3f7', '#81d4fa', '#b3e5fc'], // Bright Blue/White-ish
  [PowerLevel.ManyPower]: ['#3794ff', '#4fc3f7', '#81d4fa', '#ffffff'], // Intense Blue/White
};

// Colors for different levels - Modern Wild White Theme
const MODERN_LEVEL_COLORS = {
  [PowerLevel.None]: ['#ffcc00', '#ffdd33'], // Yellow
  [PowerLevel.Power]: ['#ffd700', '#ffea00', '#fff700', '#ffcc00'], // Yellow shades
  [PowerLevel.SuperPower]: ['#ffd700', '#ffea00', '#fff700', '#ffcc00', '#ffffff'], // Yellow/White
  [PowerLevel.ManyPower]: ['#ffd700', '#ffea00', '#fff700', '#ffcc00', '#ffffff'], // Intense yellow/white
};

// Random neon colors for Modern theme particles (used regardless of level)
const MODERN_NEON_COLORS = ['#ffd700', '#ffea00', '#fff700', '#ffcc00', '#ffffff'];

const getLevelColors = (theme: ThemeMode, level: PowerLevel): string[] => {
  if (theme === 'mesh') return MESH_LEVEL_COLORS[level];
  if (theme === 'terminal') return TERMINAL_LEVEL_COLORS[level];
  if (theme === 'vscode') return VSCODE_LEVEL_COLORS[level];
  return MODERN_LEVEL_COLORS[level];
};

const COMBO_THRESHOLDS = {
  POWER: 10,
  SUPER: 30,
  MANY: 60,
};

// Detect a ```mermaid code fence inside a <pre> element and return its source
const extractMermaidCode = (children: React.ReactNode): string | null => {
  const child = Array.isArray(children) ? children[0] : children;
  if (!React.isValidElement(child)) return null;
  const props = child.props as { className?: unknown; children?: unknown };
  if (typeof props.className !== 'string' || !props.className.includes('language-mermaid')) {
    return null;
  }
  const inner = props.children;
  return Array.isArray(inner) ? inner.join('') : String(inner ?? '');
};

// Helper for random range
const random = (min: number, max: number) => Math.random() * (max - min) + min;

type ViewMode = 'edit' | 'preview';

export default function App() {
  // Multi-page document state. `text` is derived from the active page so every
  // existing consumer (copy/send/preview/gutter/char count) keeps working.
  const localPages = useMemo(() => loadLocalPages(), []);
  const [pages, setPages] = useState<EditorPage[]>(() => localPages?.pages ?? [firstPage()]);
  const [activePageId, setActivePageId] = useState<string>(() => localPages?.activePageId ?? pages[0].id);
  // Stable ref so sync callbacks can resolve the active page without being
  // re-created on every page switch (that would reconnect the socket)
  const activePageIdRef = useRef(activePageId);
  useEffect(() => { activePageIdRef.current = activePageId; }, [activePageId]);

  const activePage = pages.find((p) => p.id === activePageId) ?? pages[0];
  const text = activePage?.content ?? '';

  const [combo, setCombo] = useState(0);
  const [maxCombo, setMaxCombo] = useState(0);
  const [config, setConfig] = useState<PowerConfig>(() => {
    // Persisted config (font size, effects toggle, ...), merged over defaults
    try {
      const stored = localStorage.getItem('powerConfig');
      if (stored) {
        const merged = { ...DEFAULT_CONFIG, ...JSON.parse(stored) };
        merged.meshColors = sanitizeMeshColors(merged.meshColors);
        merged.meshTextColor = sanitizeHexColor(merged.meshTextColor, DEFAULT_CONFIG.meshTextColor);
        merged.ttsVoice = TTS_VOICES.some((v) => v.id === merged.ttsVoice)
          ? merged.ttsVoice
          : DEFAULT_TTS_VOICE;
        return merged;
      }
    } catch { /* corrupted storage - fall back to defaults */ }
    return DEFAULT_CONFIG;
  });
  const [showConfig, setShowConfig] = useState(false);
  const [showWorkspaceMenu, setShowWorkspaceMenu] = useState(false);
  const workspaceMenuRef = useRef<HTMLDivElement>(null);
  const workspacePanelRef = useRef<HTMLDivElement>(null);
  const headerToolsRef = useRef<HTMLDivElement>(null);
  const [workspaceMenuPos, setWorkspaceMenuPos] = useState<{ top: number; left: number } | null>(null);
  const [shakeClass, setShakeClass] = useState('');
  const [caretY, setCaretY] = useState(0);
  const [hudSide, setHudSide] = useState<'left' | 'right'>('right');
  const [viewMode, setViewMode] = useState<ViewMode>('edit');
  const [copied, setCopied] = useState(false);
  const [themeMode, setThemeMode] = useState<ThemeMode>('mesh');
  const [sendStatus, setSendStatus] = useState<'idle' | 'sending' | 'success' | 'error'>('idle');
  const [sendUpdateKey, setSendUpdateKey] = useState(0); // Force re-render on mobile
  const [undoStatus, setUndoStatus] = useState<'idle' | 'undoing' | 'success' | 'error'>('idle');

  // Authentication state
  const [user, setUser] = useState<User | null>(null);
  const [showLoginModal, setShowLoginModal] = useState(false);
  const [loginForm, setLoginForm] = useState({ email: '', password: '' });
  const [loginError, setLoginError] = useState('');
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  // Stable callback for sync content updates to prevent reconnection cycles.
  // Multi-page-aware: a pages envelope replaces the collection, while legacy
  // plain-text content (pre-multi-page server documents) lands in the active page.
  const applySyncedContent = useCallback((content: string) => {
    const incomingPages = parsePagesEnvelope(content);
    if (incomingPages) {
      setPages(incomingPages);
      setActivePageId((prev) =>
        incomingPages.some((p) => p.id === prev) ? prev : incomingPages[0].id
      );
    } else {
      setPages((prev) =>
        prev.map((p) => (p.id === activePageIdRef.current ? { ...p, content } : p))
      );
    }
  }, []);

  // The whole collection travels through the single-document sync channel as a
  // tagged JSON envelope (the server treats content as an opaque string)
  const syncPayload = useMemo(() => serializePages(pages), [pages]);

  // Multi-device sync
  const { syncStatus, manualSync, refreshSync } = useSync({
    user,
    text: syncPayload,
    onContentReceived: applySyncedContent,
    debounceMs: parseInt(import.meta.env.VITE_SYNC_DEBOUNCE_MS || '1500', 10)
  });

  // WhiteNote workspace selector (send target)
  const { workspaces, loading: workspacesLoading, selectedWorkspaceId, setSelectedWorkspaceId } = useWorkspaces({ user });

  // --- Page Operations (bottom rail) ---

  const updateActiveContent = useCallback((content: string) => {
    setPages((prev) => prev.map((p) => (p.id === activePageIdRef.current ? { ...p, content } : p)));
  }, []);

  const handleAddPage = () => {
    if (pages.length >= MAX_PAGES) return;
    const page = createPage(nextDefaultTitle(pages), '');
    setPages((prev) => (prev.length >= MAX_PAGES ? prev : [...prev, page]));
    setActivePageId(page.id);
  };

  const handleRenamePage = (id: string, title: string) => {
    setPages((prev) => prev.map((p) => (p.id === id ? { ...p, title } : p)));
  };

  const handleDeletePage = (id: string) => {
    if (pages.length <= 1) return; // never leave the app without a page
    const idx = pages.findIndex((p) => p.id === id);
    const next = pages.filter((p) => p.id !== id);
    setPages(next);
    // If the deleted page was active, move to its nearest neighbor
    if (id === activePageId) {
      setActivePageId((next[Math.max(0, idx - 1)] ?? next[0]).id);
    }
  };

  // Persist pages locally so they survive reloads (also the store for
  // anonymous users; logged-in users get server content on connect)
  useEffect(() => {
    saveLocalPages(pages, activePageId);
  }, [pages, activePageId]);

  // Reset scroll position when switching pages (both textarea and gutter)
  useEffect(() => {
    if (inputRef.current) inputRef.current.scrollTop = 0;
    if (gutterInnerRef.current) gutterInnerRef.current.style.transform = 'translateY(0px)';
  }, [activePageId]);


  // Workspace dropdown: close on outside click / Escape / logout
  useEffect(() => {
    if (!showWorkspaceMenu) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      // The panel lives outside the trigger's wrapper (fixed positioning), so both
      // have to be treated as "inside the menu" to keep it open while using it
      if (workspaceMenuRef.current?.contains(target)) return;
      if (workspacePanelRef.current?.contains(target)) return;
      setShowWorkspaceMenu(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowWorkspaceMenu(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [showWorkspaceMenu]);

  // Anchor the fixed dropdown under its trigger button, right edges aligned
  const positionWorkspaceMenu = useCallback(() => {
    const btn = workspaceMenuRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const width = 240; // matches the panel's w-60
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
    setWorkspaceMenuPos({ top: rect.bottom + 8, left });
  }, []);

  useEffect(() => {
    if (!showWorkspaceMenu) return;
    positionWorkspaceMenu();
    window.addEventListener('resize', positionWorkspaceMenu);
    return () => window.removeEventListener('resize', positionWorkspaceMenu);
  }, [showWorkspaceMenu, positionWorkspaceMenu]);

  // Toolbar right-edge pinning: while the buttons fit, CSS keeps them right-aligned.
  // Once they overflow, park the scroll at the end so the toolbar looks the same as on
  // desktop and the user swipes backwards for the sync/login buttons. A ResizeObserver
  // on the button row re-pins whenever buttons appear/disappear or change size.
  useLayoutEffect(() => {
    const row = headerToolsRef.current;
    const scroller = row?.parentElement;
    if (!row || !scroller) return;
    const pinRight = () => { scroller.scrollLeft = scroller.scrollWidth; };
    pinRight();
    const observer = new ResizeObserver(pinRight);
    observer.observe(row);
    window.addEventListener('resize', pinRight);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', pinRight);
    };
  }, []);

  useEffect(() => {
    if (!user) setShowWorkspaceMenu(false);
  }, [user]);

  // Check for existing session on mount
  useEffect(() => {
    const checkSession = () => {
      const storedUser = localStorage.getItem('user');
      if (storedUser) {
        try {
          setUser(JSON.parse(storedUser));
        } catch (err) {
          console.error('Failed to parse user data:', err);
          localStorage.removeItem('user');
        }
      }
    };
    checkSession();
  }, []);

  // Refs for engine
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const particlesRef = useRef<Particle[]>([]);
  // Keystroke energy (0..1) feeding the mesh background shader. A plain ref:
  // handleInput must stay light and never re-render (same rule as particles)
  const typingEnergyRef = useRef(0);
  const lastTimeRef = useRef<number>(0);
  const comboTimeoutRef = useRef<number | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // AI ghost-text completion. Login-gated twice: `enabled` requires a logged-in
  // user (guests never fire requests, sidebar toggle hidden for them), and the
  // backend answers 401 without a verified session cookie.
  const ai = useAiComplete({
    enabled: config.aiComplete && !!user,
    text,
    inputRef,
    updateContent: updateActiveContent,
  });
  const { suggestion: aiSuggestion } = ai;
  const aiGhostRef = useRef<HTMLDivElement>(null);

  // Text-to-speech (Edge TTS via /api/tts/speak). Login-gated twice: the
  // speaker button/settings render only for logged-in users, and the backend
  // answers 401 without a verified session cookie.
  const tts = useTts({ enabled: !!user, voice: config.ttsVoice, pageId: activePageId, text, controlsVisible: showConfig });
  const ttsOverlayRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const speechHighlight = tts.highlight;
  const speechVisible = tts.highlightVisible;
  const previewSpeechPlugin = useMemo(
    () => highlightSpeechInPreview(text, speechHighlight, speechVisible),
    [text, speechHighlight, speechVisible],
  );

  // Persist config (font size, effects toggle, sliders) across reloads
  useEffect(() => {
    try { localStorage.setItem('powerConfig', JSON.stringify(config)); } catch { /* storage full/unavailable */ }
  }, [config]);

  // Line-number gutter: logical lines + measured wrapped heights of each line
  const gutterInnerRef = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => text.split('\n'), [text]);
  const [lineHeights, setLineHeights] = useState<number[]>([]);
  const [boxWidth, setBoxWidth] = useState(0);
  const digits = Math.max(2, String(lines.length).length);
  // 10px = left inset for the left-aligned numbers; rest = digit width
  const gutterWidthPx = Math.ceil(digits * 0.62 * config.fontSize + 10);

  // Derived State
  const getPowerLevel = useCallback((currentCombo: number): PowerLevel => {
    if (currentCombo >= COMBO_THRESHOLDS.MANY) return PowerLevel.ManyPower;
    if (currentCombo >= COMBO_THRESHOLDS.SUPER) return PowerLevel.SuperPower;
    if (currentCombo >= COMBO_THRESHOLDS.POWER) return PowerLevel.Power;
    return PowerLevel.None;
  }, []);

  const currentLevel = getPowerLevel(combo);

  // --- Particle Engine ---

  const spawnParticles = (x: number, y: number, level: PowerLevel) => {
    if (!canvasRef.current) return;

    // Scale quantity based on level
    let count = config.particleCount;
    if (level === PowerLevel.SuperPower) count *= 1.5;
    if (level === PowerLevel.ManyPower) count *= 2.5;

    const colors = getLevelColors(themeMode, level);

    for (let i = 0; i < count; i++) {
      const angle = random(0, Math.PI * 2);
      const velocity = random(config.velocity * 0.5, config.velocity * (level >= PowerLevel.ManyPower ? 2 : 1.2));

      // For modern theme, use random neon colors regardless of level
      const particleColor = themeMode === 'modern'
        ? MODERN_NEON_COLORS[Math.floor(random(0, MODERN_NEON_COLORS.length))]
        : colors[Math.floor(random(0, colors.length))];

      const particle: Particle = {
        x,
        y,
        vx: Math.cos(angle) * velocity,
        vy: Math.sin(angle) * velocity,
        alpha: 1,
        color: particleColor,
        size: random(config.baseRadius, config.baseRadius * (level >= PowerLevel.ManyPower ? 2.5 : 1.5)),
        life: config.life,
        maxLife: config.life
      };

      particlesRef.current.push(particle);
    }
  };

  const updateAndDraw = useCallback((time: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Handle resizing
    if (canvas.width !== window.innerWidth || canvas.height !== window.innerHeight) {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
    }

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const particles = particlesRef.current;
    
    // Config values usage
    // Gravity only applies strongly on higher levels or if configured explicitly
    const effectiveGravity = (currentLevel >= PowerLevel.ManyPower || config.gravity > 0.5) 
      ? config.gravity 
      : config.gravity * 0.2; // Reduced gravity for lower levels

    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      
      p.x += p.vx;
      p.y += p.vy;
      p.vy += effectiveGravity;
      p.life--;
      p.alpha = p.life / p.maxLife;

      // Draw
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fillStyle = p.color;
      ctx.globalAlpha = p.alpha;
      ctx.fill();
      ctx.globalAlpha = 1;

      if (p.life <= 0) {
        particles.splice(i, 1);
      }
    }

    lastTimeRef.current = requestAnimationFrame(updateAndDraw);
  }, [config, currentLevel, themeMode]);

  // Start Loop
  useEffect(() => {
    lastTimeRef.current = requestAnimationFrame(updateAndDraw);
    return () => cancelAnimationFrame(lastTimeRef.current);
  }, [updateAndDraw]);

  // Measure the wrapped height of every logical line with a hidden mirror div
  // that shares the textarea's exact styles, so gutter numbers stay aligned
  // even when long lines soft-wrap (incl. CJK text).
  useEffect(() => {
    if (viewMode !== 'edit') return;
    const ta = inputRef.current;
    if (!ta || text === '') { setLineHeights([]); return; }

    const cs = window.getComputedStyle(ta);
    const contentWidth = ta.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    if (contentWidth <= 0) return;

    const mirror = document.createElement('div');
    const props = ['boxSizing', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'tabSize', 'whiteSpace', 'overflowWrap', 'wordBreak'];
    props.forEach((p) => {
      // @ts-ignore - computed-style keys map directly to style properties
      mirror.style[p] = cs[p];
    });
    mirror.style.position = 'absolute';
    mirror.style.visibility = 'hidden';
    mirror.style.top = '0';
    mirror.style.left = '-9999px';
    mirror.style.width = `${contentWidth}px`;

    const blocks = lines.map((line) => {
      const b = document.createElement('div');
      b.textContent = line === '' ? '\u200b' : line; // zero-width space keeps empty lines one row tall
      mirror.appendChild(b);
      return b;
    });

    document.body.appendChild(mirror);
    const heights = blocks.map((b) => b.getBoundingClientRect().height);
    document.body.removeChild(mirror);

    setLineHeights(heights);
    if (gutterInnerRef.current) {
      gutterInnerRef.current.style.transform = `translateY(${-ta.scrollTop}px)`;
    }
  }, [lines, text, config.fontSize, viewMode, boxWidth, gutterWidthPx]);

  // Re-measure when the textarea width changes (sidebar toggle, rotation, window resize)
  useEffect(() => {
    const ta = inputRef.current;
    if (!ta || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setBoxWidth(ta.clientWidth));
    ro.observe(ta);
    return () => ro.disconnect();
  }, []);

  useLayoutEffect(() => {
    const overlay = ttsOverlayRef.current;
    const textarea = inputRef.current;
    if (!overlay || !textarea) return;
    const matchTextarea = () => {
      overlay.style.width = `${textarea.clientWidth}px`;
      overlay.style.height = `${textarea.clientHeight}px`;
      overlay.scrollTop = textarea.scrollTop;
    };
    matchTextarea();
    const observer = new ResizeObserver(matchTextarea);
    observer.observe(textarea);
    return () => observer.disconnect();
  }, [speechHighlight, viewMode, themeMode, config.fontSize, gutterWidthPx]);

  useLayoutEffect(() => {
    if (!speechVisible || !speechHighlight) return;
    const viewport = viewMode === 'edit' ? inputRef.current : previewRef.current;
    const layer = viewMode === 'edit' ? ttsOverlayRef.current : previewRef.current;
    if (!viewport || !layer) return;
    followSpeech(viewport, Array.from(layer.querySelectorAll('.tts-highlight-visible')));
    if (viewMode === 'edit') layer.scrollTop = viewport.scrollTop;
  }, [speechVisible, speechHighlight, viewMode]);

  // --- Input Handling ---

  const triggerShake = (level: PowerLevel) => {
    let animClass = '';
    if (level === PowerLevel.Power) animClass = 'shake-level-1';
    if (level === PowerLevel.SuperPower) animClass = 'shake-level-2';
    if (level === PowerLevel.ManyPower) animClass = 'shake-level-3';

    if (animClass) {
      setShakeClass(''); // Reset to allow re-trigger
      // Force reflow/next tick
      setTimeout(() => setShakeClass(animClass), 0);
    }
  };

  const handleInput = (e: React.FormEvent<HTMLTextAreaElement>) => {
    const target = e.currentTarget;
    updateActiveContent(target.value);

    // Feed the mesh background shader (kept before the effects gate so the
    // background breathes with typing even in Plain Mode)
    typingEnergyRef.current = Math.min(1, typingEnergyRef.current + 0.12);

    // AI completion: re-debounce the ghost suggestion on every input (before
    // the effects gate — completion works in Plain Mode too; IME compositions
    // are skipped inside the hook via setComposing)
    ai.notifyInput();

    // Plain mode: skip combo counting, particles, shake and caret tracking
    if (!config.effectsEnabled) return;

    // Update Combo
    setCombo(prev => {
      const next = prev + 1;
      if (next > maxCombo) setMaxCombo(next);
      return next;
    });

    // Reset Combo Timer
    if (comboTimeoutRef.current) clearTimeout(comboTimeoutRef.current);
    // @ts-ignore - setTimeout returns number in browser
    comboTimeoutRef.current = setTimeout(() => {
      setCombo(0);
    }, 1500 + (combo * 10)); // Higher combo gives slightly longer grace period

    // Logic for particles and effects
    const level = getPowerLevel(combo + 1); // +1 because state hasn't updated yet for render, but we know it's hit
    
    // Calculate spawn position
    const coords = getCaretCoordinates(target);
    const spawnX = coords.left;
    const spawnY = coords.top + config.spawnHeightOffset;

    // Calculate HUD position (Relative to the text area container)
    // coords.top is absolute page Y. We need Y relative to the container.
    // The container is the relative parent. The textarea is inside it.
    // We can assume the textarea top is roughly 0 relative to container, 
    // but better to be precise using bounding rects.
    const rect = target.getBoundingClientRect();
    const relativeY = coords.top - (rect.top + window.scrollY);
    
    // Determine which side to show the HUD
    // coords.left is page absolute X. rect.left is viewport X.
    // We want position relative to the element's start.
    const relativeX = coords.left - (rect.left + window.scrollX);
    const isRightHalf = relativeX > (rect.width / 2);
    
    // If cursor is on Right (>50%), HUD goes Left.
    // If cursor is on Left (<=50%), HUD goes Right.
    setHudSide(isRightHalf ? 'left' : 'right');

    // Textarea has padding (p-8 = 2rem = 32px).
    // The caret relativeY includes this padding.
    // We'll set the caretY state to this value to position the HUD.
    setCaretY(relativeY);

    // Trigger Effects
    spawnParticles(spawnX, spawnY, level);
    triggerShake(level);
  };

  // AI suggestion keyboard handling: Tab accepts, Escape dismisses, caret
  // navigation invalidates (the ghost is anchored to one caret position)
  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!aiSuggestion) return;
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      ai.accept();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      ai.dismiss();
    } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) {
      ai.dismiss();
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error('Failed to copy:', err);
    }
  };

  const handleLogin = async () => {
    if (!loginForm.email.trim() || !loginForm.password.trim()) {
      setLoginError('Please enter email and password');
      return;
    }

    setIsLoggingIn(true);
    setLoginError('');

    try {
      // Step 1: Get CSRF token
      const csrfResponse = await fetch('/api/auth/csrf', {
        credentials: 'include',
      });

      if (!csrfResponse.ok) {
        throw new Error('Failed to get CSRF token');
      }

      const csrfData = await csrfResponse.json();
      const csrfToken = csrfData.csrfToken;

      // Step 2: Login using fetch with manual redirect handling
      const loginFormData = new URLSearchParams();
      loginFormData.append('csrfToken', csrfToken);
      loginFormData.append('email', loginForm.email);
      loginFormData.append('password', loginForm.password);
      // Don't set callbackUrl - let NextAuth use default
      // Don't set json - we'll handle redirect manually

      const response = await fetch('/api/auth/callback/credentials', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        credentials: 'include',
        body: loginFormData,
        redirect: 'manual', // Don't follow redirects automatically
      });

      // Step 3: Check if login was successful (redirect status)
      if (response.type === 'opaqueredirect' || response.status === 302 || response.status === 301) {
        // Login successful! The server set cookies and wants to redirect
        // Instead of following redirect, we'll fetch session directly
        const sessionResponse = await fetch('/api/auth/session', {
          credentials: 'include',
        });

        if (sessionResponse.ok) {
          const sessionData = await sessionResponse.json();
          if (sessionData?.user) {
            const userData: User = {
              id: sessionData.user.id || sessionData.user.email,
              email: sessionData.user.email,
              name: sessionData.user.name,
            };
            localStorage.setItem('user', JSON.stringify(userData));
            setUser(userData);
            setShowLoginModal(false);
            setLoginForm({ email: '', password: '' });
          } else {
            setLoginError('Login successful but failed to get user data');
          }
        } else {
          setLoginError('Login successful but failed to get session');
        }
      } else {
        // Login failed - try to get error message
        try {
          const errorData = await response.json();
          setLoginError(errorData.error || errorData.message || 'Login failed');
        } catch {
          setLoginError('Invalid email or password');
        }
      }
    } catch (err) {
      console.error('Login error:', err);
      setLoginError('Network error. Please try again.');
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    try {
      const csrfResponse = await fetch('/api/auth/csrf', { credentials: 'include' });
      const { csrfToken } = await csrfResponse.json();
      await fetch('/api/auth/signout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        credentials: 'include',
        body: new URLSearchParams({ csrfToken, callbackUrl: window.location.origin }),
        redirect: 'manual',
      });
    } catch (err) {
      console.error('Logout error:', err);
    } finally {
      localStorage.removeItem('user');
      setUser(null);
    }
  };

  const handleSend = async () => {
    if (!text.trim()) return;

    // Check authentication
    if (!user) {
      setShowLoginModal(true);
      return;
    }

    setSendStatus('sending');
    try {
      // Use relative path - nginx will proxy to backend
      const response = await fetch('/api/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        credentials: 'include', // REQUIRED for auth
        body: JSON.stringify({ content: text, workspaceId: selectedWorkspaceId }),
      });

      if (response.ok) {
        setSendStatus('success');
        setSendUpdateKey(prev => prev + 1); // Force re-render on mobile
        setTimeout(() => {
          setSendStatus('idle');
          setSendUpdateKey(prev => prev + 1);
        }, 2000);
      } else if (response.status === 401) {
        // Session expired
        setSendStatus('idle');
        setUser(null);
        localStorage.removeItem('user');
        setShowLoginModal(true);
        setLoginError('Session expired. Please login again.');
      } else {
        setSendStatus('error');
        setTimeout(() => setSendStatus('idle'), 2000);
      }
    } catch (err) {
      console.error('Failed to send:', err);
      setSendStatus('error');
      setTimeout(() => setSendStatus('idle'), 2000);
    }
  };

  const handleUndo = async () => {
    // Check authentication
    if (!user) {
      setShowLoginModal(true);
      return;
    }

    setUndoStatus('undoing');
    try {
      const response = await fetch('/api/sync/documents/undo', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: '{}',
        credentials: 'include',
      });

      if (response.ok) {
        const data = await response.json();
        // Undo restores the previous server version: a pages envelope replaces
        // the collection, legacy plain text lands in the active page
        const restoredPages = parsePagesEnvelope(data.content);
        if (restoredPages) {
          setPages(restoredPages);
          setActivePageId((prev) =>
            restoredPages.some((p) => p.id === prev) ? prev : restoredPages[0].id
          );
        } else {
          updateActiveContent(data.content);
        }
        setUndoStatus('success');
        setTimeout(() => setUndoStatus('idle'), 2000);
        // Trigger manual sync to update client version
        setTimeout(() => manualSync && manualSync(), 100);
      } else if (response.status === 401) {
        setUndoStatus('idle');
        setUser(null);
        localStorage.removeItem('user');
        setShowLoginModal(true);
        setLoginError('Session expired. Please login again.');
      } else if (response.status === 400) {
        const error = await response.json();
        setUndoStatus('error');
        setTimeout(() => setUndoStatus('idle'), 2000);
        console.error('Undo failed:', error.error);
      } else {
        setUndoStatus('error');
        setTimeout(() => setUndoStatus('idle'), 2000);
      }
    } catch (err) {
      console.error('Failed to undo:', err);
      setUndoStatus('error');
      setTimeout(() => setUndoStatus('idle'), 2000);
    }
  };

  // --- Render Helpers ---

  const getLevelLabel = () => {
    switch (currentLevel) {
      case PowerLevel.ManyPower: return 'MANY POWER';
      case PowerLevel.SuperPower: return 'SUPER POWER';
      case PowerLevel.Power: return 'POWER';
      default: return '';
    }
  };

  const getLevelColorClass = () => {
    if (isMesh) {
      switch (currentLevel) {
        case PowerLevel.ManyPower: return 'text-[#d6f4ff]';
        case PowerLevel.SuperPower: return 'text-[#d6f4ff]';
        case PowerLevel.Power: return 'text-[#8fd4ff]';
        default: return 'text-[#9fd8ff]';
      }
    }
    if (isTerminal) {
      switch (currentLevel) {
        case PowerLevel.ManyPower: return 'crt-glow text-[#d6f4ff]';
        case PowerLevel.SuperPower: return 'crt-glow text-[#d6f4ff]';
        case PowerLevel.Power: return 'crt-glow-subtle text-[#7fdbff]';
        default: return 'text-terminal';
      }
    } else if (isVSCode) {
      switch (currentLevel) {
        case PowerLevel.ManyPower: return 'text-white';
        case PowerLevel.SuperPower: return 'text-[#4fc3f7]';
        case PowerLevel.Power: return 'text-[#007acc]';
        default: return 'text-[#555555]';
      }
    } else {
      // Modern theme
      switch (currentLevel) {
        case PowerLevel.ManyPower: return 'text-[#ffcc00] font-bold neon-pulse';
        case PowerLevel.SuperPower: return 'text-[#ffd700] font-semibold';
        case PowerLevel.Power: return 'text-[#ffea00] font-medium';
        default: return 'text-[#ffcc00]';
      }
    }
  };

  // Theme-based color helpers
  const getPrimaryColor = () => {
    if (themeMode === 'mesh') return '#9fd8ff'; // Ice blue primary
    if (themeMode === 'terminal') return '#00bfff'; // Electronic blue primary
    if (themeMode === 'vscode') return '#d4d4d4';
    return '#1a1a1a'; // Modern - dark gray-black
  };
  const getSecondaryColor = () => {
    if (themeMode === 'mesh') return '#5e88a8'; // Dim ice blue
    if (themeMode === 'terminal') return '#0087b3'; // Deep blue secondary
    if (themeMode === 'vscode') return '#858585';
    return '#666666'; // Modern - medium gray
  };
  const getAccentColor = () => {
    if (themeMode === 'mesh') return '#c2e9ff'; // Pale ice accent
    if (themeMode === 'terminal') return '#7fdbff'; // Light blue accent (right side)
    if (themeMode === 'vscode') return '#007acc';
    return '#ffd700'; // Modern - gold/yellow
  };
  const getBgColor = () => {
    if (themeMode === 'mesh') return '#030812'; // Near-black blue (shader base)
    if (themeMode === 'terminal') return '#001122'; // Deep blue-black background
    if (themeMode === 'vscode') return '#1e1e1e';
    return '#fffde7'; // Modern - pale yellow
  };
  const getBorderColor = () => {
    if (themeMode === 'mesh') return '#2a5d85'; // Steel blue border
    if (themeMode === 'terminal') return '#00bfff'; // Blue border (left side)
    if (themeMode === 'vscode') return '#3c3c3c';
    return '#e0e0e0'; // Modern - light gray border
  };
  const getHeaderBgColor = () => {
    if (themeMode === 'mesh') return '#071427'; // Translucent-dark header
    if (themeMode === 'terminal') return '#001122'; // Deep blue-black header
    if (themeMode === 'vscode') return '#252526';
    return '#fafafa'; // Modern - off-white header
  };

  // Theme-based class helpers
  const isMesh = themeMode === 'mesh';
  const isTerminal = themeMode === 'terminal';
  const isVSCode = themeMode === 'vscode';
  const isModern = themeMode === 'modern';

  const bodyContainerClass = (() => {
    // h-[100dvh]: definite height so the editor's h-full resolves on mobile,
    // and dvh adapts when the soft keyboard opens
    if (isMesh) return 'h-[100dvh] bg-[#030812] overflow-hidden flex flex-col';
    if (isTerminal) return 'h-[100dvh] bg-terminal overflow-hidden flex flex-col crt-scanlines';
    if (isVSCode) return 'h-[100dvh] bg-[#1e1e1e] overflow-hidden flex flex-col';
    return 'h-[100dvh] bg-[#fffde7] overflow-hidden flex flex-col modern-pattern';
  })();

  const curvatureFlickerClass = isTerminal ? 'crt-curvature crt-flicker' : '';
  const headerClass = (() => {
    // No backdrop-filter: .header-tools (touch-scrollable) lives inside the header,
    // and blurred layers break touch swiping. Mesh theme: no fill either — the
    // animated gradient is the background everywhere (owner request).
    if (isMesh) return 'relative z-10 flex px-3 py-2 justify-between items-center border-b border-[#1e4d6e]';
    if (isTerminal) return 'relative z-10 flex p-2 justify-between items-center border-b-2 border-terminal bg-terminal-black';
    if (isVSCode) return 'relative z-10 flex px-3 py-2 justify-between items-center border-b border-[#3c3c3c] bg-[#252526]';
    return 'relative z-10 flex px-4 py-3 justify-between items-center border-b border-[#ffd700] bg-[#fffde7] shadow-sm';
  })();

  const themeBtnClass = (() => {
    if (isMesh) return 'mesh-btn p-1.5';
    if (isTerminal) return 'terminal-btn p-1';
    if (isVSCode) return 'vscode-btn p-1.5';
    return 'modern-btn p-2';
  })();

  const asciiBoxClass = (() => {
    if (isMesh) return 'relative w-full h-full mesh-box';
    if (isTerminal) return 'relative w-full h-full ascii-box bg-terminal-black';
    if (isVSCode) return 'relative w-full h-full vscode-box bg-[#1e1e1e]';
    return 'relative w-full h-full modern-box bg-[#fffde7]';
  })();

  const textareaClass = (() => {
    // Mesh text color comes from config.meshTextColor via inline style (settable
    // in the sidebar), so no Tailwind text-color class here
    if (isMesh) return 'block-cursor mesh-scrollbar w-full h-full bg-transparent border-0 p-8 font-mono focus:outline-none resize-none leading-relaxed selection:bg-[#1c4a6e] selection:text-[#e8f6ff] rounded-md';
    if (isTerminal) return 'block-cursor terminal-scrollbar w-full h-full bg-transparent border-0 p-8 font-terminal text-terminal focus:outline-none resize-none leading-relaxed selection:bg-terminal selection:text-[#d6f4ff]';
    if (isVSCode) return 'vscode-cursor vscode-scrollbar w-full h-full bg-transparent border-0 p-8 font-mono text-[#d4d4d4] focus:outline-none resize-none leading-relaxed selection:bg-[#007acc] selection:text-white rounded-md';
    return 'modern-cursor modern-scrollbar w-full h-full bg-transparent border-0 p-8 font-sans text-[#1a1a1a] focus:outline-none resize-none leading-relaxed selection:bg-[#ffd700] selection:text-black rounded-lg';
  })();

  const previewClass = (() => {
    if (isMesh) return 'mesh-scrollbar w-full h-full bg-transparent border-0 p-8 font-mono leading-relaxed mesh-markdown-preview';
    if (isTerminal) return 'terminal-scrollbar w-full h-full bg-transparent border-0 p-8 font-terminal text-terminal leading-relaxed markdown-preview';
    if (isVSCode) return 'vscode-scrollbar w-full h-full bg-transparent border-0 p-8 font-mono text-[#d4d4d4] leading-relaxed vscode-markdown-preview';
    return 'modern-scrollbar w-full h-full bg-transparent border-0 p-8 font-sans text-[#1a1a1a] leading-relaxed modern-markdown-preview';
  })();

  const editorWrapperClass = (() => {
    // h-full: fill <main> (flex-1 min-h-0), which shrinks to make room for the
    // header and the bottom page rail
    return 'w-full h-full sm:max-w-[calc(100vw-160px)] relative z-20';
  })();

  // min-h-0: without it a flex item refuses to shrink below its content, so long
  // markdown in preview mode stretches <main> past the viewport and the preview
  // never becomes scrollable on narrow (mobile) layouts
  const mainClass = `flex-1 min-h-0 flex flex-col items-center justify-start p-2 sm:px-[15px] sm:py-[15px] relative z-20 ${shakeClass}`;

  const configSidebarClass = (() => {
    // mesh-sidebar: re-anchors the inherited text color to a fixed readable one
    // (this panel is excluded from the user-set text color)
    if (isMesh) return `mesh-sidebar fixed inset-y-0 right-0 w-80 bg-[#04101f]/95 backdrop-blur-md border-l border-[#1e4d6e] shadow-2xl transform transition-transform duration-300 z-50 ${showConfig ? 'translate-x-0' : 'translate-x-full'}`;
    if (isTerminal) return `fixed inset-y-0 right-0 w-80 bg-terminal border-l-2 border-terminal shadow-lg transform transition-transform duration-300 z-50 ${showConfig ? 'translate-x-0' : 'translate-x-full'}`;
    if (isVSCode) return `fixed inset-y-0 right-0 w-80 bg-[#252526] border-l border-[#3c3c3c] shadow-2xl transform transition-transform duration-300 z-50 ${showConfig ? 'translate-x-0' : 'translate-x-full'}`;
    return `fixed inset-y-0 right-0 w-80 bg-[#fffde7] border-l border-[#ffd700] shadow-2xl transform transition-transform duration-300 z-50 ${showConfig ? 'translate-x-0' : 'translate-x-full'}`;
  })();

  const rangeInputClass = (() => {
    if (isMesh) return 'w-full mesh-range';
    if (isTerminal) return 'w-full terminal-range';
    if (isVSCode) return 'w-full vscode-range';
    return 'w-full modern-range';
  })();

  // Themed workspace dropdown (custom popup — native <select> options can't be themed).
  // Fixed-position: the toolbar is a horizontal scroll container, so an absolutely
  // positioned panel living inside it would be clipped. Position comes from the
  // trigger button's viewport rect (see workspaceMenuPos).
  const workspaceMenuPanelClass = (() => {
    if (isMesh) return 'fixed z-50 w-60 max-h-72 overflow-y-auto mesh-scrollbar mesh-panel border border-[#1e4d6e] rounded-md shadow-2xl';
    if (isTerminal) return 'fixed z-50 w-60 max-h-72 overflow-y-auto terminal-scrollbar bg-terminal-black border-2 border-terminal shadow-lg';
    if (isVSCode) return 'fixed z-50 w-60 max-h-72 overflow-y-auto vscode-scrollbar bg-[#252526] border border-[#3c3c3c] rounded-md shadow-2xl';
    return 'fixed z-50 w-60 max-h-72 overflow-y-auto modern-scrollbar bg-white border border-[#ffd700] rounded-lg shadow-xl';
  })();

  const workspaceMenuHeaderClass = (() => {
    if (isMesh) return 'px-3 py-2 text-xs font-mono text-[#5e88a8] tracking-wider border-b border-[#173a54]';
    if (isTerminal) return 'px-3 py-2 text-xs font-terminal text-terminal-dim tracking-wider border-b border-terminal-dim';
    if (isVSCode) return 'px-3 py-2 text-xs font-mono text-[#858585] tracking-wider border-b border-[#3c3c3c]';
    return 'px-3 py-2 text-xs font-sans text-[#999999] tracking-wider border-b border-[#e0e0e0]';
  })();

  const getWorkspaceItemClass = (selected: boolean) => {
    // Mesh rows use hand-written classes: dynamically rendered dropdown rows
    // must not depend on Tailwind CDN runtime generation (same trap as
    // bg-terminal-green)
    if (isMesh) return `w-full flex items-center justify-between gap-2 px-3 py-2 text-sm font-mono text-left cursor-pointer truncate ${selected ? 'mesh-item-active' : 'mesh-text mesh-item-hover'}`;
    if (isTerminal) return `w-full flex items-center justify-between gap-2 px-3 py-2 text-sm font-terminal text-left cursor-pointer truncate ${selected ? 'bg-terminal-green' : 'text-terminal hover:bg-terminal-green'}`;
    if (isVSCode) return `w-full flex items-center justify-between gap-2 px-3 py-2 text-sm font-mono text-left cursor-pointer truncate ${selected ? 'bg-[#094771] text-white' : 'text-[#cccccc] hover:bg-[#2a2d2e] hover:text-white'}`;
    return `w-full flex items-center justify-between gap-2 px-3 py-2 text-sm font-sans text-left cursor-pointer truncate ${selected ? 'bg-[#fff3c4] text-[#1a1a1a] font-medium' : 'text-[#1a1a1a] hover:bg-[#fffde7]'}`;
  };

  return (
    // Mesh: the container also carries the user-set text color — the whole UI
    // (header, page rail, editor, icons) inherits it via `color: inherit` /
    // removed text-color classes. The config sidebar re-anchors to a fixed
    // color via .mesh-sidebar so it stays readable whatever the user picks.
    <div className={bodyContainerClass} style={isMesh ? { backgroundColor: config.meshColors[0], color: config.meshTextColor } : undefined}>
      {isTerminal && <div className={curvatureFlickerClass} />}
      {/* Mesh theme: full-viewport Paper Shaders MeshGradient, reacts to typing */}
      {isMesh && <MeshBackground energyRef={typingEnergyRef} colors={config.meshColors} />}
      {/* Particle Canvas Overlay */}
      <canvas
        ref={canvasRef}
        className="fixed top-0 left-0 pointer-events-none z-50 w-full h-full"
      />

      {/* Header - Show buttons on mobile, full header on desktop */}
      <header className={`${headerClass} ${showWorkspaceMenu ? '!z-40' : ''}`}>
        <div className="flex items-center gap-2 hidden sm:flex">
          <div className={`p-1 border-2 ${(() => {
            if (isMesh) return currentLevel >= PowerLevel.ManyPower ? 'border-[#d6f4ff] animate-pulse rounded-md' : 'border-[#2a5d85] rounded-md';
            if (isTerminal) return currentLevel >= PowerLevel.ManyPower ? 'border-[#d6f4ff] animate-pulse' : 'border-terminal';
            if (isVSCode) return 'border-[#3c3c3c] rounded';
            return 'border-[#ffd700] rounded-lg';
          })()}`}>
             {currentLevel >= PowerLevel.ManyPower
              ? <Flame className={`w-4 h-4 ${isMesh ? 'text-[#d6f4ff]' : isTerminal ? 'text-[#d6f4ff] crt-glow' : isVSCode ? 'text-white' : 'text-[#ffd700]'}`} />
              : <Zap className={`w-4 h-4 ${isMesh ? '' : isTerminal ? 'text-terminal crt-glow' : isVSCode ? 'text-[#007acc]' : 'text-[#ffd700]'}`} />
             }
          </div>
          <div>
            <h1 className={`font-terminal text-lg tracking-tight ${(() => {
              // Mesh: no text-color class — inherits the user-set meshTextColor
              if (isMesh) return 'font-mono';
              if (isTerminal) return 'text-terminal crt-glow';
              if (isVSCode) return 'text-[#d4d4d4] font-mono';
              return 'text-[#1a1a1a] font-sans font-bold';
            })()}`}>
              POWER
            </h1>
          </div>
        </div>

        {/* Buttons - Show on both mobile and desktop. Always one line; on narrow screens the
            row scrolls sideways (swipe) to reach the buttons that overflow. */}
        <div className="header-tools flex flex-1 min-w-0">
          <div ref={headerToolsRef} className="header-tools-row flex items-center gap-2">
            {config.effectsEnabled && (
            <div className={`text-right hidden sm:block ${isMesh ? 'font-mono' : isTerminal ? 'font-terminal' : isVSCode ? 'font-mono' : 'font-sans'}`}>
              <div className={`text-xs uppercase tracking-wider ${isMesh ? 'opacity-70' : isTerminal ? 'text-terminal-dim' : isVSCode ? 'text-[#858585]' : 'text-[#666666]'}`}>MAX STREAK</div>
              <div className={`text-base ${isMesh ? '' : isTerminal ? 'text-terminal crt-glow' : isVSCode ? 'text-[#007acc]' : 'text-[#ffd700] font-bold'}`}>{maxCombo}</div>
            </div>
            )}
            {/* Sync Status Indicator - Only show when logged in (dots only, no cloud icon) */}
            {user && syncStatus && (
              <div className="flex items-center gap-1.5" title={`Last synced: ${syncStatus.lastSyncedAt ? new Date(syncStatus.lastSyncedAt).toLocaleTimeString() : 'Never'}`}>
                <div className={`w-2 h-2 rounded-full ${syncStatus.connected ? (isMesh ? 'bg-gradient-to-r from-[#3d8fc4] to-[#7fd0ff]' : isTerminal ? 'bg-gradient-to-r from-[#00bfff] to-[#7fdbff]' : 'bg-green-500') : 'bg-red-500'} ${syncStatus.syncing ? 'animate-pulse' : ''}`} />
                {syncStatus.pendingChanges && <div className="w-2 h-2 rounded-full bg-yellow-500 animate-ping" />}
              </div>
            )}
            {/* Manual Sync Refresh - reconnect dead socket & pull latest, only when logged in */}
            {user && (
              <button
                onClick={refreshSync}
                className={themeBtnClass}
                title={syncStatus.connected ? 'Refresh: pull latest from server' : 'Refresh: reconnect sync'}
              >
                <RefreshCcw className={`w-4 h-4 ${syncStatus.syncing ? 'animate-spin' : ''} ${isMesh ? '' : isTerminal ? '' : isVSCode ? 'text-[#858585]' : 'text-[#cccccc]'}`} />
              </button>
            )}
            {/* Login/Logout Button */}
            {user ? (
              <button
                onClick={handleLogout}
                className={`${themeBtnClass} flex items-center gap-1.5`}
                title={`Logout as ${user.email}`}
              >
                <span className={`text-xs max-w-[120px] truncate ${isMesh ? 'font-mono' : isTerminal ? 'font-terminal' : isVSCode ? 'font-mono' : 'font-sans'} ${
                  isMesh ? '' : isTerminal ? 'text-terminal' : isVSCode ? 'text-[#d4d4d4]' : 'text-[#1a1a1a]'
                }`}>
                  {user.name || user.email}
                </span>
                <X className={`w-3 h-3 ${isMesh ? '' : isTerminal ? 'text-terminal' : isVSCode ? 'text-[#858585]' : 'text-[#666666]'}`} />
              </button>
            ) : (
              <button
                onClick={() => setShowLoginModal(true)}
                className={themeBtnClass}
                title="Login"
              >
                <Lock className={`w-4 h-4 ${isMesh ? '' : isTerminal ? '' : isVSCode ? 'text-[#858585]' : 'text-[#cccccc]'}`} />
              </button>
            )}
            {/* Send Button - Only show when logged in */}
            {user && (
            <>
            <button
              onClick={handleUndo}
              className={themeBtnClass}
              title={undoStatus === 'success' ? 'Undone!' : undoStatus === 'error' ? 'No history!' : undoStatus === 'undoing' ? 'Undoing...' : 'Undo'}
              disabled={undoStatus === 'undoing'}
            >
              {undoStatus === 'success' ? (
                <Check className={`w-4 h-4 ${isMesh ? '' : isTerminal ? 'text-terminal' : isVSCode ? 'text-[#007acc]' : 'text-[#ffd700]'}`} />
              ) : undoStatus === 'error' ? (
                <AlertCircle className="w-4 h-4 text-red-500" />
              ) : undoStatus === 'undoing' ? (
                <Undo className={`w-4 h-4 animate-pulse ${isMesh ? 'opacity-60' : isTerminal ? 'text-terminal-dim' : isVSCode ? 'text-[#858585]' : 'text-[#cccccc]'}`} />
              ) : (
                <Undo className={`w-4 h-4 ${isMesh ? '' : isTerminal ? '' : isVSCode ? 'text-[#858585]' : 'text-[#cccccc]'}`} />
              )}
            </button>
            <button
              key={sendUpdateKey}
              onClick={handleSend}
              className={themeBtnClass}
              title={sendStatus === 'success' ? 'Sent!' : sendStatus === 'error' ? 'Failed!' : sendStatus === 'sending' ? 'Sending...' : 'Send'}
              disabled={sendStatus === 'sending'}
            >
              {sendStatus === 'success' ? (
                <CheckCircle2 className={`w-4 h-4 ${isMesh ? '' : isTerminal ? 'text-terminal' : isVSCode ? 'text-[#007acc]' : 'text-[#ffd700]'}`} />
              ) : sendStatus === 'error' ? (
                <AlertCircle className="w-4 h-4 text-red-500" />
              ) : sendStatus === 'sending' ? (
                <Send className={`w-4 h-4 animate-pulse ${isMesh ? 'opacity-60' : isTerminal ? 'text-terminal-dim' : isVSCode ? 'text-[#858585]' : 'text-[#cccccc]'}`} />
              ) : (
                <Send className={`w-4 h-4 ${isMesh ? '' : isTerminal ? '' : isVSCode ? 'text-[#858585]' : 'text-[#cccccc]'}`} />
              )}
            </button>
            {/* Read aloud (TTS) - only show when logged in */}
            <button
              onClick={tts.toggle}
              className={themeBtnClass}
              title={tts.playing ? 'Pause reading' : 'Read aloud'}
              aria-label={tts.playing ? 'Pause reading' : 'Read aloud'}
            >
              {tts.playing ? (
                <Pause className={`w-4 h-4 animate-pulse ${isMesh ? 'opacity-70' : isTerminal ? 'text-terminal' : isVSCode ? 'text-[#007acc]' : 'text-[#ffd700]'}`} />
              ) : (
                <Volume2 className={`w-4 h-4 ${isMesh ? '' : isTerminal ? '' : isVSCode ? 'text-[#858585]' : 'text-[#cccccc]'}`} />
              )}
            </button>
            </>
            )}
            <button
              onClick={handleCopy}
              className={themeBtnClass}
              title={copied ? 'Copied!' : 'Copy'}
            >
              {copied ? <Check className={`w-4 h-4 ${isMesh ? '' : isTerminal ? 'text-[#7fdbff]' : isVSCode ? 'text-[#007acc]' : 'text-[#ffd700]'}`} /> : <Copy className={`w-4 h-4 ${isMesh ? '' : isTerminal ? '' : isVSCode ? 'text-[#858585]' : 'text-[#cccccc]'}`} />}
            </button>
            <button
              onClick={() => setViewMode(viewMode === 'edit' ? 'preview' : 'edit')}
              className={themeBtnClass}
              title={viewMode === 'edit' ? 'Preview' : 'Edit'}
            >
              {viewMode === 'edit'
                ? <Eye className={`w-4 h-4 ${isMesh ? '' : isTerminal ? '' : isVSCode ? 'text-[#858585]' : 'text-[#cccccc]'}`} />
                : <Edit className={`w-4 h-4 ${isMesh ? '' : isTerminal ? '' : isVSCode ? 'text-[#858585]' : 'text-[#cccccc]'}`} />
              }
            </button>
            <button
              onClick={() => {
                if (themeMode === 'mesh') setThemeMode('terminal');
                else if (themeMode === 'terminal') setThemeMode('vscode');
                else if (themeMode === 'vscode') setThemeMode('modern');
                else setThemeMode('mesh');
              }}
              className={themeBtnClass}
              title={`Switch to ${themeMode === 'mesh' ? 'Terminal Theme' : themeMode === 'terminal' ? 'VS Code Theme' : themeMode === 'vscode' ? 'Modern Theme' : 'Mesh Theme'}`}
            >
              {themeMode === 'mesh' ? <Sparkles className="w-4 h-4" /> : themeMode === 'terminal' ? <Monitor className="w-4 h-4" /> : themeMode === 'vscode' ? <Sun className="w-4 h-4" /> : <Terminal className="w-4 h-4" />}
            </button>
            <button
              onClick={() => setShowConfig(!showConfig)}
              className={themeBtnClass}
              aria-label="Settings"
              aria-expanded={showConfig}
            >
              <Settings className={`w-4 h-4 ${isMesh ? '' : isTerminal ? '' : isVSCode ? 'text-[#858585]' : 'text-[#cccccc]'}`} />
            </button>
            {/* Workspace (send target) dropdown — rightmost header button, custom themed popup */}
            {user && (
              <div ref={workspaceMenuRef}>
                <button
                  onClick={() => { positionWorkspaceMenu(); setShowWorkspaceMenu(!showWorkspaceMenu); }}
                  className={`${themeBtnClass} flex items-center gap-0.5`}
                  title={`Send target: ${workspaces.find((w) => w.id === selectedWorkspaceId)?.name ?? 'Default workspace'}`}
                >
                  <FolderKanban className={`w-4 h-4 ${isMesh ? '' : isTerminal ? 'text-terminal' : isVSCode ? 'text-[#858585]' : 'text-[#cccccc]'}`} />
                  <ChevronDown className={`w-3 h-3 transition-transform ${showWorkspaceMenu ? 'rotate-180' : ''} ${isMesh ? 'opacity-70' : isTerminal ? 'text-terminal-dim' : isVSCode ? 'text-[#858585]' : 'text-[#999999]'}`} />
                </button>
              </div>
            )}
          </div>
        </div>
        {/* Panel is fixed-positioned so the swipeable toolbar above can't clip it */}
        {user && showWorkspaceMenu && workspaceMenuPos && (
          <div
            ref={workspacePanelRef}
            className={workspaceMenuPanelClass}
            style={{ top: workspaceMenuPos.top, left: workspaceMenuPos.left }}
          >
            <div className={workspaceMenuHeaderClass}>
              {isMesh ? 'send target' : isTerminal ? '[ SEND TARGET ]' : isVSCode ? 'send target' : 'Send Target'}
            </div>
            {workspacesLoading ? (
              <div className={`px-3 py-3 text-sm ${isMesh ? 'font-mono text-[#5e88a8]' : isTerminal ? 'font-terminal text-terminal-dim' : isVSCode ? 'font-mono text-[#858585]' : 'font-sans text-[#999999]'}`}>
                {isMesh ? 'Loading workspaces...' : isTerminal ? 'LOADING...' : 'Loading workspaces...'}
              </div>
            ) : workspaces.length === 0 ? (
              <div className={`px-3 py-3 text-sm ${isMesh ? 'font-mono text-[#5e88a8]' : isTerminal ? 'font-terminal text-terminal-dim' : isVSCode ? 'font-mono text-[#858585]' : 'font-sans text-[#999999]'}`}>
                {isMesh ? 'No workspaces — messages go to your default' : isTerminal ? '[ ACCOUNT DEFAULT ]' : 'No workspaces — messages go to your default'}
              </div>
            ) : (
              <>
                <button
                  className={getWorkspaceItemClass(!selectedWorkspaceId)}
                  onClick={() => { setSelectedWorkspaceId(null); setShowWorkspaceMenu(false); }}
                >
                  <span className="truncate">{isMesh ? 'Default workspace' : isTerminal ? '-- DEFAULT --' : 'Default workspace'}</span>
                  {!selectedWorkspaceId && <Check className="w-3.5 h-3.5 shrink-0" />}
                </button>
                {workspaces.map((ws) => (
                  <button
                    key={ws.id}
                    className={getWorkspaceItemClass(selectedWorkspaceId === ws.id)}
                    onClick={() => { setSelectedWorkspaceId(ws.id); setShowWorkspaceMenu(false); }}
                  >
                    <span className="truncate">{ws.name}</span>
                    {selectedWorkspaceId === ws.id && <Check className="w-3.5 h-3.5 shrink-0" />}
                  </button>
                ))}
              </>
            )}
          </div>
        )}
      </header>

      {/* Main Content Area */}
      <main className={mainClass}>

        {/* Text Editor Wrapper */}
        <div className={editorWrapperClass}>
          {isMesh && <div className="absolute inset-0 bg-[#134e71]/20 blur-xl transform scale-105 opacity-30" />}
          {isTerminal && <div className="absolute inset-0 bg-terminal/10 blur-xl transform scale-105 opacity-50" />}
          {isVSCode && <div className="absolute inset-0 bg-[#007acc]/5 blur-xl transform scale-105 opacity-30" />}
          {isModern && <div className="absolute inset-0 bg-[#ffd700]/5 blur-xl transform scale-105 opacity-20" />}

          {/* Dynamic Combo HUD */}
          <div
            className={`
              absolute z-40 pointer-events-none flex flex-col justify-center
              transition-all duration-300 ease-out
              ${hudSide === 'right' ? 'right-8 items-end' : 'left-8 items-start'}
              ${combo > 0 && config.effectsEnabled ? 'opacity-100' : 'opacity-0'}
            `}
            style={{
              top: caretY,
              transform: `translateY(-50%) translateX(${combo > 0 ? '0' : (hudSide === 'right' ? '2rem' : '-2rem')})`
            }}
          >
            <div className={`flex flex-col ${hudSide === 'right' ? 'items-end' : 'items-start'}`}>
              <div className={`relative flex items-center gap-2 ${hudSide === 'right' ? 'flex-row' : 'flex-row-reverse'}`}>
                {currentLevel >= PowerLevel.ManyPower && (
                  <span className="text-2xl animate-pulse">[**]</span>
                )}
                <span className={`font-terminal text-5xl sm:text-7xl leading-none ${getLevelColorClass()}`}>
                  {combo}x
                </span>
              </div>

              {currentLevel > PowerLevel.None && (
                <div className={`mt-1 flex flex-col ${hudSide === 'right' ? 'items-end' : 'items-start'}`}>
                   <div className={`font-terminal tracking-[0.2em] text-sm animate-pulse ${getLevelColorClass()}`}>
                    [{getLevelLabel()}]
                   </div>
                   {currentLevel === PowerLevel.ManyPower && (
                      <span className={`text-xs font-terminal ${isMesh ? 'opacity-60' : isTerminal ? 'text-terminal-dim' : isVSCode ? 'text-[#858585]' : 'text-[#666666]'}`}>
                        {isMesh ? '<use with caution>' : isTerminal ? 'USE WITH CAUTION' : isVSCode ? '<use with caution>' : '⚠ use with caution'}
                      </span>
                   )}
                </div>
              )}

            </div>
          </div>

          {/* Editor Box */}
          <div className={asciiBoxClass}>
            {/* Line-number gutter: numbers only on lines that contain text */}
            {viewMode === 'edit' && (
              <div
                className={`absolute top-0 bottom-0 left-0 z-10 overflow-hidden pointer-events-none select-none ${isMesh ? 'font-mono' : isTerminal ? 'font-terminal' : isVSCode ? 'font-mono' : 'font-sans'}`}
                style={{ width: `${gutterWidthPx}px` }}
              >
                <div ref={gutterInnerRef} style={{ paddingTop: 32, fontSize: `${config.fontSize}px` }}>
                  {lines.map((line, i) => (
                    <div key={i} className="leading-relaxed text-left pl-2.5" style={{ height: lineHeights[i] ?? config.fontSize * 1.625 }}>
                      {line.trim() !== '' && (
                        <span className={isMesh ? 'opacity-60' : isTerminal ? 'text-terminal-dim' : isVSCode ? 'text-[#858585]' : 'text-[#aaaaaa]'}>
                          {i + 1}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <textarea
              ref={inputRef}
              value={text}
              onChange={handleInput}
              onKeyDown={handleTextareaKeyDown}
              onClick={() => { if (aiSuggestion) ai.dismiss(); }}
              onCompositionStart={() => ai.setComposing(true)}
              onCompositionEnd={() => ai.setComposing(false)}
              onScroll={(e) => {
                if (gutterInnerRef.current) {
                  gutterInnerRef.current.style.transform = `translateY(${-e.currentTarget.scrollTop}px)`;
                }
                if (ttsOverlayRef.current) {
                  ttsOverlayRef.current.scrollTop = e.currentTarget.scrollTop;
                }
                if (aiGhostRef.current) {
                  aiGhostRef.current.scrollTop = e.currentTarget.scrollTop;
                }
              }}
              spellCheck={false}
              className={textareaClass}
              placeholder={isMesh ? '// Start typing — the gradient listens...' : isTerminal ? "// START TYPING TO CHARGE YOUR POWER..." : isVSCode ? "// Start typing to charge your power..." : "// Start typing to unleash your power..."}
              style={{ display: viewMode === 'edit' ? 'block' : 'none', fontSize: `${config.fontSize}px`, paddingLeft: `${14 + gutterWidthPx}px`, paddingRight: `${14 + gutterWidthPx}px`, color: isMesh ? config.meshTextColor : undefined }}
            />
            {speechHighlight && viewMode === 'edit' && (
              <div
                ref={ttsOverlayRef}
                aria-hidden
                className={`tts-editor-overlay ${isTerminal ? 'font-terminal' : isModern ? 'font-sans' : 'font-mono'}`}
                style={{ fontSize: config.fontSize, paddingInline: 14 + gutterWidthPx }}
              >
                {text.slice(0, speechHighlight.start)}
                <mark
                  key={speechHighlight.start}
                  className={`tts-highlight ${speechVisible ? 'tts-highlight-visible' : ''}`}
                >
                  {text.slice(speechHighlight.start, speechHighlight.end)}
                </mark>
                {text.slice(speechHighlight.end)}
                {text.endsWith('\n') && '\u200b'}
              </div>
            )}
            {/* AI ghost-text suggestion: an overlay mirroring the textarea's exact
                box model (font class, size, padding) — prefix rendered transparent,
                completion dimmed, so text wraps pixel-for-pixel like the real text */}
            {aiSuggestion && viewMode === 'edit' && (
              <div
                ref={(el) => {
                  aiGhostRef.current = el;
                  if (el) el.scrollTop = inputRef.current?.scrollTop ?? 0;
                }}
                aria-hidden
                className={`ai-ghost-overlay ${isMesh ? 'font-mono' : isTerminal ? 'font-terminal' : isVSCode ? 'font-mono' : 'font-sans'}`}
                style={{
                  fontSize: `${config.fontSize}px`,
                  paddingTop: 32,
                  paddingBottom: 32,
                  paddingLeft: `${14 + gutterWidthPx}px`,
                  paddingRight: `${14 + gutterWidthPx}px`,
                }}
              >
                <span className="ai-ghost-before">{text.slice(0, aiSuggestion.caret)}</span>
                <span className={isMesh ? 'ai-ghost-suggestion-mesh' : isTerminal ? 'ai-ghost-suggestion-terminal' : isVSCode ? 'ai-ghost-suggestion-vscode' : 'ai-ghost-suggestion-modern'}>
                  {aiSuggestion.text}
                </span>
              </div>
            )}
            {/* AI accept chip: tap-friendly accept for touch devices (no Tab key);
                doubles as the desktop affordance. Positioned bottom-left so it
                never covers the char counter */}
            {aiSuggestion && viewMode === 'edit' && (
              <button
                onClick={ai.accept}
                className={`${themeBtnClass} absolute bottom-3 left-3 z-20 flex items-center gap-1`}
                title={isTerminal ? '[ ACCEPT AI COMPLETION ]' : 'Accept AI completion (Tab)'}
              >
                <span className={`text-xs ${isMesh ? 'font-mono' : isTerminal ? 'font-terminal' : isVSCode ? 'font-mono' : 'font-sans'}`}>
                  {isTerminal ? '[ TAB ⇥ ]' : 'Tab ⇥'}
                </span>
              </button>
            )}
            <div
              ref={previewRef}
              className={previewClass}
              style={{ display: viewMode === 'preview' ? 'block' : 'none', fontSize: `${config.fontSize}px`, color: isMesh ? config.meshTextColor : undefined }}
            >
              {viewMode === 'preview' && (
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  rehypePlugins={[rehypeRaw, [rehypeSanitize, markdownSanitizeSchema], previewSpeechPlugin, rehypeHighlight]}
                  components={{
                    mark: ({ node, ...props }) => <mark key={speechHighlight?.start} {...props} />,
                    pre: ({ children }) => {
                      const mermaidCode = extractMermaidCode(children);
                      if (mermaidCode !== null) {
                        return <MermaidDiagram code={mermaidCode} theme={themeMode} />;
                      }
                      return <pre>{children}</pre>;
                    },
                  }}
                >
                  {text}
                </ReactMarkdown>
              )}
            </div>

            <div className={`absolute bottom-4 right-4 text-sm font-mono pointer-events-none ${isMesh ? 'text-[#5e88a8]' : isTerminal ? 'text-terminal-dim' : isVSCode ? 'text-[#858585]' : 'text-[#999999]'}`}>
              [{text.length} CHARS]
            </div>
          </div>
        </div>
      </main>

      {/* Bottom page rail — Google-Docs-style multi-page switcher */}
      {activePage && (
        <PageRail
          pages={pages}
          activePageId={activePage.id}
          themeMode={themeMode}
          canAdd={pages.length < MAX_PAGES}
          onSelect={setActivePageId}
          onAdd={handleAddPage}
          onRename={handleRenamePage}
          onDelete={handleDeletePage}
        />
      )}

      {/* Configuration Sidebar */}
      <div className={configSidebarClass}>
        <div className="p-6 h-full overflow-y-auto">
          <div className={`flex justify-between items-center mb-8 border-b ${isMesh ? 'border-[#173a54]' : isTerminal ? 'border-terminal-dim' : isVSCode ? 'border-[#3c3c3c]' : 'border-[#e0e0e0]'} pb-4`}>
            <h2 className={`text-xl flex items-center gap-2 ${(() => {
              if (isMesh) return 'font-mono text-[#9fd8ff]';
              if (isTerminal) return 'font-terminal text-terminal crt-glow';
              if (isVSCode) return 'font-mono text-[#d4d4d4]';
              return 'font-sans text-[#1a1a1a] font-bold';
            })()}`}>
              {isMesh ? 'Config' : isTerminal ? '[ CONFIG ]' : isVSCode ? 'Config' : 'Config'}
            </h2>
            <div className="flex items-center gap-3">
              <button onClick={() => setConfig(DEFAULT_CONFIG)} className={themeBtnClass}>
                <RefreshCcw className={`w-4 h-4 ${isMesh ? 'text-[#9fd8ff]' : isTerminal ? '' : isVSCode ? 'text-[#858585]' : 'text-[#cccccc]'}`} />
              </button>
              <button
                onClick={() => setShowConfig(false)}
                className={themeBtnClass}
              >
                <X className={`w-5 h-5 ${isMesh ? 'text-[#9fd8ff]' : isTerminal ? '' : isVSCode ? 'text-[#858585]' : 'text-[#cccccc]'}`} />
              </button>
            </div>
          </div>

          <div className="space-y-4">
            <ControlGroup label="ALL EFFECTS" themeMode={themeMode}>
              <button
                onClick={() => setConfig({ ...config, effectsEnabled: !config.effectsEnabled })}
                className={`w-full py-2 px-4 border transition-all duration-200 ${
                  config.effectsEnabled
                    ? (isMesh ? 'border-[#2a5d85] text-[#9fd8ff] font-mono hover:bg-[#2a5d85] hover:text-[#e8f6ff]'
                       : isTerminal ? 'border-terminal text-terminal font-terminal hover:bg-terminal hover:text-black'
                       : isVSCode ? 'border-[#007acc] text-[#007acc] font-mono hover:bg-[#007acc] hover:text-white'
                       : 'border-[#ffd700] text-[#ffd700] font-sans hover:bg-[#ffd700] hover:text-black')
                    : (isMesh ? 'border-[#173a54] text-[#5e88a8] font-mono hover:border-[#2a5d85]'
                       : isTerminal ? 'border-terminal-dim text-terminal-dim font-terminal hover:bg-terminal-dim hover:text-black'
                       : isVSCode ? 'border-[#3c3c3c] text-[#858585] font-mono hover:border-[#007acc]'
                       : 'border-[#e0e0e0] text-[#999999] font-sans hover:border-[#ffd700]')
                }`}
              >
                {config.effectsEnabled
                  ? (isTerminal ? '[ POWER MODE: ON ]' : 'Power Mode: On')
                  : (isTerminal ? '[ PLAIN MODE ]' : 'Plain Mode (no effects)')}
              </button>
              <div className={`mt-1 text-xs ${isMesh ? 'text-[#5e88a8] font-mono' : isTerminal ? 'text-terminal-dim font-terminal' : isVSCode ? 'text-[#858585] font-mono' : 'text-[#999999] font-sans'}`}>
                {isTerminal ? '[ SHAKE / COMBO / PARTICLES ]' : 'Shake · Combo · Particles'}
              </div>
            </ControlGroup>

            {/* AI ghost-text completion — logged-in users only (guests never
                see the toggle; the backend also rejects them with 401) */}
            {user && (
              <ControlGroup label="AI COMPLETION" themeMode={themeMode}>
                <button
                  onClick={() => {
                    ai.dismiss();
                    setConfig({ ...config, aiComplete: !config.aiComplete });
                  }}
                  className={`w-full py-2 px-4 border transition-all duration-200 ${
                    config.aiComplete
                      ? (isMesh ? 'border-[#2a5d85] text-[#9fd8ff] font-mono hover:bg-[#2a5d85] hover:text-[#e8f6ff]'
                         : isTerminal ? 'border-terminal text-terminal font-terminal hover:bg-terminal hover:text-black'
                         : isVSCode ? 'border-[#007acc] text-[#007acc] font-mono hover:bg-[#007acc] hover:text-white'
                         : 'border-[#ffd700] text-[#ffd700] font-sans hover:bg-[#ffd700] hover:text-black')
                      : (isMesh ? 'border-[#173a54] text-[#5e88a8] font-mono hover:border-[#2a5d85]'
                         : isTerminal ? 'border-terminal-dim text-terminal-dim font-terminal hover:bg-terminal-dim hover:text-black'
                         : isVSCode ? 'border-[#3c3c3c] text-[#858585] font-mono hover:border-[#007acc]'
                         : 'border-[#e0e0e0] text-[#999999] font-sans hover:border-[#ffd700]')
                  }`}
                >
                  {config.aiComplete
                    ? (isTerminal ? '[ AI COMPLETION: ON ]' : 'AI Completion: On')
                    : (isTerminal ? '[ AI COMPLETION: OFF ]' : 'AI Completion: Off')}
                </button>
                <div className={`mt-1 text-xs ${isMesh ? 'text-[#5e88a8] font-mono' : isTerminal ? 'text-terminal-dim font-terminal' : isVSCode ? 'text-[#858585] font-mono' : 'text-[#999999] font-sans'}`}>
                  {isTerminal
                    ? '[ PAUSE → GHOST TEXT → TAB ACCEPT → ESC DISMISS ]'
                    : 'Pause while typing for a ghost suggestion · Tab accept · Esc dismiss'}
                </div>
                {ai.error && (
                  <div className="mt-1 text-xs text-red-500">
                    {isTerminal ? `[ERROR] ${ai.error}` : ai.error}
                  </div>
                )}
              </ControlGroup>
            )}

            {/* Text-to-speech voice — logged-in users only (guests never see
                it; the backend also rejects them with 401) */}
            {user && (
              <ControlGroup label="TEXT TO SPEECH" themeMode={themeMode}>
                <button
                  onClick={() => {
                    const index = TTS_VOICES.findIndex((v) => v.id === config.ttsVoice);
                    const next = TTS_VOICES[(index + 1) % TTS_VOICES.length];
                    setConfig({ ...config, ttsVoice: next.id });
                  }}
                  className={`w-full py-2 px-4 border transition-all duration-200 ${
                    isMesh ? 'border-[#2a5d85] text-[#9fd8ff] font-mono hover:bg-[#2a5d85] hover:text-[#e8f6ff]'
                      : isTerminal ? 'border-terminal text-terminal font-terminal hover:bg-terminal hover:text-black'
                      : isVSCode ? 'border-[#007acc] text-[#007acc] font-mono hover:bg-[#007acc] hover:text-white'
                      : 'border-[#ffd700] text-[#ffd700] font-sans hover:bg-[#ffd700] hover:text-black'
                  }`}
                >
                  {(() => {
                    const voice = TTS_VOICES.find((v) => v.id === config.ttsVoice) ?? TTS_VOICES[0];
                    return isTerminal ? `[ VOICE: ${voice.label.toUpperCase()} ]` : `Voice: ${voice.label}`;
                  })()}
                </button>
                <div role="group" aria-label="Read aloud controls" className="tts-controls">
                  {[
                    { label: 'Previous sentence', icon: SkipBack, action: tts.previous, disabled: !tts.canGoPrevious },
                    { label: 'Play reading', icon: Play, action: tts.play, disabled: tts.playing },
                    { label: 'Pause reading', icon: Pause, action: tts.pause, disabled: !tts.canPause },
                    { label: 'Next sentence', icon: SkipForward, action: tts.next, disabled: !tts.canGoNext },
                    { label: 'Skip to next line', icon: FastForward, action: tts.nextLine, disabled: !tts.canGoNextLine },
                  ].map(({ label, icon: Icon, action, disabled }) => (
                    <button
                      key={label}
                      type="button"
                      className={themeBtnClass}
                      aria-label={label}
                      title={label}
                      onClick={action}
                      disabled={disabled}
                    >
                      <Icon className="w-4 h-4" />
                    </button>
                  ))}
                </div>
                {tts.error && (
                  <div className="mt-1 text-xs text-red-500">
                    {isTerminal ? `[ERROR] ${tts.error}` : tts.error}
                  </div>
                )}
              </ControlGroup>
            )}

            <ControlGroup label="FONT SIZE" themeMode={themeMode}>
              <input
                type="range" min="8" max="32" step="1"
                value={config.fontSize}
                onChange={(e) => setConfig({...config, fontSize: Number(e.target.value)})}
                className={rangeInputClass}
              />
              <div className={`flex justify-between text-xs mt-1 ${isMesh ? 'text-[#5e88a8] font-mono' : isTerminal ? 'text-terminal-dim font-terminal' : isVSCode ? 'text-[#858585] font-mono' : 'text-[#999999] font-sans'}`}>
                <span>[8px]</span>
                <span className={isMesh ? 'text-[#9fd8ff]' : isTerminal ? 'text-terminal crt-glow' : isVSCode ? 'text-[#007acc]' : 'text-[#ffd700] font-bold'}>[{config.fontSize}px]</span>
                <span>[32px]</span>
              </div>
            </ControlGroup>

            <ControlGroup label="PARTICLES PER KEY" themeMode={themeMode}>
              <input
                type="range" min="1" max="20" step="1"
                value={config.particleCount}
                onChange={(e) => setConfig({...config, particleCount: Number(e.target.value)})}
                className={rangeInputClass}
              />
              <div className={`flex justify-between text-xs mt-1 ${isMesh ? 'text-[#5e88a8] font-mono' : isTerminal ? 'text-terminal-dim font-terminal' : isVSCode ? 'text-[#858585] font-mono' : 'text-[#999999] font-sans'}`}>
                <span>[1]</span>
                <span className={isMesh ? 'text-[#9fd8ff]' : isTerminal ? 'text-terminal crt-glow' : isVSCode ? 'text-[#007acc]' : 'text-[#ffd700] font-bold'}>[{config.particleCount}]</span>
                <span>[20]</span>
              </div>
            </ControlGroup>

            <ControlGroup label="GRAVITY" themeMode={themeMode}>
              <input
                type="range" min="0" max="2" step="0.05"
                value={config.gravity}
                onChange={(e) => setConfig({...config, gravity: Number(e.target.value)})}
                className={rangeInputClass}
              />
              <div className={`flex justify-between text-xs mt-1 ${isMesh ? 'text-[#5e88a8] font-mono' : isTerminal ? 'text-terminal-dim font-terminal' : isVSCode ? 'text-[#858585] font-mono' : 'text-[#999999] font-sans'}`}>
                <span>[ZERO]</span>
                <span className={isMesh ? 'text-[#9fd8ff]' : isTerminal ? 'text-terminal crt-glow' : isVSCode ? 'text-[#007acc]' : 'text-[#ffd700] font-bold'}>[{config.gravity.toFixed(2)}]</span>
                <span>[HEAVY]</span>
              </div>
            </ControlGroup>

            <ControlGroup label="VELOCITY" themeMode={themeMode}>
              <input
                type="range" min="1" max="15" step="1"
                value={config.velocity}
                onChange={(e) => setConfig({...config, velocity: Number(e.target.value)})}
                className={rangeInputClass}
              />
               <div className={`flex justify-between text-xs mt-1 ${isMesh ? 'text-[#5e88a8] font-mono' : isTerminal ? 'text-terminal-dim font-terminal' : isVSCode ? 'text-[#858585] font-mono' : 'text-[#999999] font-sans'}`}>
                <span>[SLOW]</span>
                <span className={isMesh ? 'text-[#9fd8ff]' : isTerminal ? 'text-terminal crt-glow' : isVSCode ? 'text-[#007acc]' : 'text-[#ffd700] font-bold'}>[{config.velocity}]</span>
                <span>[FAST]</span>
              </div>
            </ControlGroup>

            <ControlGroup label="PARTICLE SIZE" themeMode={themeMode}>
              <input
                type="range" min="1" max="10" step="0.5"
                value={config.baseRadius}
                onChange={(e) => setConfig({...config, baseRadius: Number(e.target.value)})}
                className={rangeInputClass}
              />
              <div className={`flex justify-between text-xs mt-1 ${isMesh ? 'text-[#5e88a8] font-mono' : isTerminal ? 'text-terminal-dim font-terminal' : isVSCode ? 'text-[#858585] font-mono' : 'text-[#999999] font-sans'}`}>
                <span>[SMALL]</span>
                <span className={isMesh ? 'text-[#9fd8ff]' : isTerminal ? 'text-terminal crt-glow' : isVSCode ? 'text-[#007acc]' : 'text-[#ffd700] font-bold'}>[{config.baseRadius}]</span>
                <span>[LARGE]</span>
              </div>
            </ControlGroup>

            {/* Mesh theme: editable gradient palette, persisted via powerConfig */}
            {isMesh && (
              <ControlGroup label="COLORS" themeMode={themeMode}>
                <div className="grid grid-cols-4 gap-2">
                  {config.meshColors.map((c, i) => (
                    <div key={i} className="flex flex-col items-center gap-1">
                      <input
                        type="color"
                        value={c}
                        title={`Gradient color ${i + 1}`}
                        onChange={(e) => {
                          const next = [...config.meshColors];
                          next[i] = e.target.value;
                          setConfig({ ...config, meshColors: next });
                        }}
                        className="mesh-color-input"
                      />
                      <span className="text-[10px] font-mono text-[#5e88a8]">{i + 1}</span>
                    </div>
                  ))}
                </div>
                <div className="flex justify-between text-xs mt-1 text-[#5e88a8] font-mono">
                  <span>[1 BASE]</span>
                  <span>[2-4 SPOTS]</span>
                </div>
                {/* Editor text color, same persistence as the palette */}
                <div className="flex items-center gap-2 mt-2">
                  <input
                    type="color"
                    value={config.meshTextColor}
                    title="Editor text color"
                    onChange={(e) => setConfig({ ...config, meshTextColor: e.target.value })}
                    className="mesh-color-input flex-1"
                  />
                  <span className="text-[10px] font-mono text-[#5e88a8] shrink-0">TEXT</span>
                </div>
                <button
                  onClick={() => setConfig({ ...config, meshColors: [...MESH_DEFAULT_COLORS], meshTextColor: DEFAULT_CONFIG.meshTextColor })}
                  className="mesh-btn w-full py-1.5 mt-2 text-xs"
                >
                  Reset colors
                </button>
              </ControlGroup>
            )}

            <div className={`pt-4 border-t-2 ${isMesh ? 'border-[#173a54]' : isTerminal ? 'border-terminal-dim' : isVSCode ? 'border-[#3c3c3c]' : 'border-[#e0e0e0]'}`}>
               <h3 className={`text-xs mb-2 ${isMesh ? 'font-mono text-[#9fd8ff]' : isTerminal ? 'font-terminal text-terminal' : isVSCode ? 'font-mono text-[#858585]' : 'font-sans text-[#666666]'}`}>
                 {isMesh ? 'Thresholds:' : isTerminal ? 'THRESHOLDS:' : 'Thresholds:'}
               </h3>
               <div className={`text-xs space-y-1 ${isMesh ? 'text-[#5e88a8] font-mono' : isTerminal ? 'text-terminal-dim font-terminal' : isVSCode ? 'text-[#858585] font-mono' : 'text-[#999999] font-sans'}`}>
                 <div className="flex justify-between">
                   <span>POWER LEVEL</span>
                   <span className={isMesh ? 'text-[#9fd8ff]' : isTerminal ? 'text-terminal' : isVSCode ? 'text-[#d4d4d4]' : 'text-[#1a1a1a]'}>[{COMBO_THRESHOLDS.POWER}]</span>
                 </div>
                 <div className="flex justify-between">
                   <span>SUPER POWER</span>
                    <span className={isMesh ? 'text-[#9fd8ff]' : isTerminal ? 'text-terminal crt-glow' : isVSCode ? 'text-[#007acc]' : 'text-[#ffd700] font-semibold'}>[{COMBO_THRESHOLDS.SUPER}]</span>
                 </div>
                 <div className="flex justify-between">
                   <span>MANY POWER</span>
                    <span className={isMesh ? 'text-[#d6f4ff]' : isTerminal ? 'text-[#d6f4ff] crt-glow' : isVSCode ? 'text-[#007acc]' : 'text-[#ffd700] font-bold'}>[{COMBO_THRESHOLDS.MANY}]</span>
                 </div>
                 <a
                   href="https://github.com/carterwayneskhizeine/CrazyTypewriter"
                   target="_blank"
                   rel="noopener noreferrer"
                   className={`flex items-center justify-center gap-2 mt-4 py-2 px-4 rounded transition-all duration-200 ${
                     isMesh
                       ? 'border border-[#2a5d85] text-[#9fd8ff] hover:bg-[#2a5d85] hover:text-[#e8f6ff]'
                       : isTerminal
                       ? 'border border-terminal text-terminal hover:bg-terminal hover:text-black'
                       : isVSCode
                       ? 'border border-[#007acc] text-[#007acc] hover:bg-[#007acc] hover:text-white'
                        : 'border border-[#ffd700] text-[#ffd700] hover:bg-[#ffd700] hover:text-black font-medium'
                   }`}
                 >
                   <Github size={18} />
                   <span>GitHub</span>
                 </a>
               </div>
            </div>
          </div>
        </div>
      </div>

      {/* Login Modal */}
      {showLoginModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          {/* Backdrop */}
          <div
            className={`absolute inset-0 backdrop-blur-sm ${
              isMesh ? 'bg-[#02060f]/70' :
              isTerminal ? 'bg-black/70' :
              isVSCode ? 'bg-black/50' :
              'bg-gray-900/30'
            }`}
            onClick={() => {
              setShowLoginModal(false);
              setLoginError('');
              setLoginForm({ email: '', password: '' });
            }}
          />

          {/* Modal */}
          <div className={`relative z-10 w-full max-w-md ${
            isMesh ? 'login-modal-mesh' :
            isTerminal ? 'login-modal-terminal' :
            isVSCode ? 'login-modal-vscode' :
            'login-modal-modern'
          }`}>
            {/* Header */}
            <div className={`${
              isMesh ? 'login-header-mesh' :
              isTerminal ? 'login-header-terminal' :
              isVSCode ? 'login-header-vscode' :
              'login-header-modern'
            }`}>
              <h2 className={`text-lg ${
                isMesh ? 'text-[#9fd8ff] font-mono' :
                isTerminal ? 'text-terminal crt-glow font-terminal' :
                isVSCode ? 'text-[#d4d4d4] font-mono' :
                'text-[#1a1a1a] font-bold font-sans'
              }`}>
                {isMesh ? 'Login' : isTerminal ? '[ LOGIN ]' : 'Login'}
              </h2>
            </div>

            {/* Body */}
            <div className={`p-8`}>
              {/* Error Message */}
              {loginError && (
                <div className={`mb-4 p-3 ${
                  isMesh ? 'login-error-mesh' :
                  isTerminal ? 'login-error-terminal' :
                  isVSCode ? 'login-error-vscode' :
                  'login-error-modern'
                }`}>
                  {isMesh ? loginError : isTerminal ? `[ERROR] ${loginError}` : loginError}
                </div>
              )}

              {/* Email Input */}
              <input
                type="email"
                value={loginForm.email}
                onChange={(e) => setLoginForm({ ...loginForm, email: e.target.value })}
                className={`w-full mb-4 ${
                  isMesh ? 'login-input-mesh' :
                  isTerminal ? 'login-input-terminal' :
                  isVSCode ? 'login-input-vscode' :
                  'login-input-modern'
                }`}
                placeholder={isTerminal ? 'ENTER EMAIL...' : 'Email'}
                autoComplete="email"
                autoFocus
                onKeyPress={(e) => {
                  if (e.key === 'Enter') {
                    const passwordInput = e.currentTarget.nextElementSibling;
                    if (passwordInput instanceof HTMLInputElement) passwordInput.focus();
                  }
                }}
              />

              {/* Password Input */}
              <input
                type="password"
                value={loginForm.password}
                onChange={(e) => setLoginForm({ ...loginForm, password: e.target.value })}
                className={`w-full mb-6 ${
                  isMesh ? 'login-input-mesh' :
                  isTerminal ? 'login-input-terminal' :
                  isVSCode ? 'login-input-vscode' :
                  'login-input-modern'
                }`}
                placeholder={isTerminal ? 'ENTER PASSWORD...' : 'Password'}
                autoComplete="current-password"
                onKeyPress={(e) => {
                  if (e.key === 'Enter') handleLogin();
                }}
              />

              {/* Login Button */}
              <button
                onClick={handleLogin}
                disabled={isLoggingIn}
                className={`w-full ${
                  isMesh ? 'login-btn-mesh' :
                  isTerminal ? 'login-btn-terminal' :
                  isVSCode ? 'login-btn-vscode' :
                  'login-btn-modern'
                }`}
                style={{ opacity: isLoggingIn ? 0.6 : 1, cursor: isLoggingIn ? 'not-allowed' : 'pointer' }}
              >
                {isLoggingIn
                  ? (isTerminal ? '[ AUTHENTICATING... ]' : 'Authenticating...')
                  : (isTerminal ? '[ LOGIN ]' : 'Login')
                }
              </button>

              {/* Cancel Button */}
              <button
                onClick={() => {
                  setShowLoginModal(false);
                  setLoginError('');
                  setLoginForm({ email: '', password: '' });
                }}
                className={`w-full mt-3 text-sm ${
                  isMesh ? 'text-[#5e88a8] hover:text-[#9fd8ff] font-mono' :
                  isTerminal ? 'text-terminal-dim hover:text-terminal font-terminal' :
                  isVSCode ? 'text-[#858585] hover:text-[#d4d4d4] font-mono' :
                  'text-[#666666] hover:text-[#1a1a1a] font-sans'
                }`}
              >
                {isMesh ? 'Cancel' : isTerminal ? '[ CANCEL ]' : 'Cancel'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const ControlGroup: React.FC<{ label: string; children: React.ReactNode; themeMode?: ThemeMode }> = ({ label, children, themeMode = 'mesh' }) => {
  const isMesh = themeMode === 'mesh';
  const isTerminal = themeMode === 'terminal';
  const isVSCode = themeMode === 'vscode';
  const isModern = themeMode === 'modern';

  return (
    <div>
      <label className={`block text-xs mb-2 ${(() => {
        if (isMesh) return 'font-mono text-[#9fd8ff] tracking-wider';
        if (isTerminal) return 'font-terminal text-terminal crt-glow-subtle tracking-wider';
        if (isVSCode) return 'font-mono text-[#d4d4d4] tracking-wider';
        return 'font-sans text-[#1a1a1a] font-semibold tracking-wider';
      })()}`}>
        {isTerminal ? `[${label}]` : `${label}`}
      </label>
      {children}
    </div>
  );
};
