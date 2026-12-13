import React, { useEffect, useRef, useState } from 'react';
import {
  ShaderMount,
  meshGradientFragmentShader,
  getShaderColorFromString,
  ShaderFitOptions,
  type MeshGradientUniforms,
} from '@paper-design/shaders';

// Default palette, shared with PowerConfig defaults in App.tsx.
// Deep, low-saturation so editor text stays readable on top.
// Index 0 is the base, 1-3 are the moving gradient spots.
export const MESH_DEFAULT_COLORS = ['#030812', '#0b2a4a', '#134e71', '#3d2b73'];

interface MeshBackgroundProps {
  /** Bumped on every keystroke (0..1); the shader reacts to it. Lives in App so handleInput stays allocation-free */
  energyRef: { current: number };
  /** Gradient palette (#rrggbb); edits apply imperatively — no re-mount, no React re-render of the shader */
  colors: string[];
}

// Idle drift vs keystroke-driven boost. Typing pushes energy toward 1 and it
// decays with a ~450ms half-life, so the gradient calms down shortly after
// you stop typing.
const IDLE = { speed: 0.16, distortion: 0.55, swirl: 0.12 };
const TYPING_BOOST = { speed: 1.35, distortion: 0.85, swirl: 0.5 };
const ENERGY_HALF_LIFE_MS = 450;

/** #rrggbb + alpha -> 8-digit hex for CSS gradients (fallback layer) */
const withAlpha = (hex: string, alpha: number): string =>
  `${hex}${Math.round(Math.max(0, Math.min(1, alpha)) * 255).toString(16).padStart(2, '0')}`;

/**
 * Full-viewport MeshGradient (Paper Shaders) background for the 'mesh' theme.
 * Mounts the vanilla ShaderMount directly instead of the React wrapper, so
 * keystrokes nudge uniforms imperatively — typing never re-renders React.
 * Palette edits come in through the `colors` prop (config sidebar) and are
 * applied with setUniforms. Falls back to a static CSS gradient (built from
 * the same palette) when WebGL2 is unavailable, and holds a still frame under
 * prefers-reduced-motion.
 */
export const MeshBackground: React.FC<MeshBackgroundProps> = ({ energyRef, colors }) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const mountRef = useRef<ShaderMount | null>(null);
  const [webglFailed, setWebglFailed] = useState(false);
  // Palette at mount time; kept current by the colors effect below
  const colorsRef = useRef(colors);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let mount: ShaderMount | null = null;
    let rafId = 0;
    let lastT = performance.now();
    let appliedSpeed = IDLE.speed;
    let appliedDistortion = IDLE.distortion;
    let appliedSwirl = IDLE.swirl;

    try {
      mount = new ShaderMount(
        host,
        meshGradientFragmentShader,
        {
          u_colors: colorsRef.current.map(getShaderColorFromString),
          u_colorsCount: colorsRef.current.length,
          u_distortion: IDLE.distortion,
          u_swirl: IDLE.swirl,
          u_grainMixer: 0.15,
          u_grainOverlay: 0.06,
          // Full-bleed object sizing: cover + slight zoom keeps spots soft at the edges
          u_fit: ShaderFitOptions.cover,
          u_scale: 1.15,
          u_rotation: 0,
          u_originX: 0.5,
          u_originY: 0.5,
          u_offsetX: 0,
          u_offsetY: 0,
          u_worldWidth: 0,
          u_worldHeight: 0,
        } satisfies MeshGradientUniforms,
        undefined, // WebGL context attributes: library defaults
        reducedMotion ? 0 : IDLE.speed,
        reducedMotion ? 60000 : 0, // deterministic static pose under reduced motion
      );
      mountRef.current = mount;
    } catch {
      // Paper Shaders throws synchronously when WebGL2 is unavailable
      setWebglFailed(true);
      return;
    }

    if (!reducedMotion) {
      const tick = (t: number) => {
        const dt = Math.min(100, t - lastT);
        lastT = t;

        // Exponential decay toward 0
        const energy = energyRef.current * Math.exp((-Math.LN2 / ENERGY_HALF_LIFE_MS) * dt);
        energyRef.current = energy < 0.001 ? 0 : energy;

        const targetSpeed = IDLE.speed + TYPING_BOOST.speed * energy;
        const targetDistortion = IDLE.distortion + TYPING_BOOST.distortion * energy;
        const targetSwirl = IDLE.swirl + TYPING_BOOST.swirl * energy;

        // Imperative-only updates: partial uniform set + speed, applied only
        // when the change is meaningful, so idle frames cost ~nothing
        if (Math.abs(targetSpeed - appliedSpeed) > 0.004) {
          mount.setSpeed(targetSpeed);
          appliedSpeed = targetSpeed;
        }
        if (
          Math.abs(targetDistortion - appliedDistortion) > 0.004 ||
          Math.abs(targetSwirl - appliedSwirl) > 0.004
        ) {
          mount.setUniforms({ u_distortion: targetDistortion, u_swirl: targetSwirl });
          appliedDistortion = targetDistortion;
          appliedSwirl = targetSwirl;
        }

        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    }

    return () => {
      cancelAnimationFrame(rafId);
      mountRef.current?.dispose();
      mountRef.current = null;
    };
    // Init once; palette updates flow through the colors effect below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [energyRef]);

  // Palette edits from the config sidebar: apply imperatively to the live mount
  useEffect(() => {
    colorsRef.current = colors;
    mountRef.current?.setUniforms({
      u_colors: colors.map(getShaderColorFromString),
      u_colorsCount: colors.length,
    });
  }, [colors]);

  if (webglFailed) {
    // Static CSS approximation built from the same palette (overrides .mesh-fallback)
    const c = colors;
    const at = (i: number) => c[i] ?? MESH_DEFAULT_COLORS[i];
    const fallbackStyle: React.CSSProperties = {
      background: [
        `radial-gradient(120% 90% at 15% 20%, ${withAlpha(at(1), 0.55)} 0%, transparent 55%)`,
        `radial-gradient(100% 80% at 80% 15%, ${withAlpha(at(3), 0.5)} 0%, transparent 50%)`,
        `radial-gradient(110% 85% at 70% 85%, ${withAlpha(at(2), 0.65)} 0%, transparent 55%)`,
        `radial-gradient(90% 70% at 25% 80%, ${withAlpha(at(1), 0.35)} 0%, transparent 50%)`,
        at(0),
      ].join(', '),
    };
    return <div className="mesh-fallback fixed inset-0 z-0 pointer-events-none" style={fallbackStyle} aria-hidden="true" />;
  }
  return <div ref={hostRef} className="fixed inset-0 z-0 pointer-events-none" aria-hidden="true" />;
};
