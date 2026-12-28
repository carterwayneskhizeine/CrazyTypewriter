import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Plus, Pencil, Trash2, AlertTriangle, ChevronUp, ChevronDown } from 'lucide-react';
import { EditorPage, ThemeMode } from '../types';

interface PageRailProps {
  pages: EditorPage[];
  activePageId: string;
  themeMode: ThemeMode;
  canAdd: boolean;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
}

// Google-Docs-mobile-style bottom page rail, collapsed by default: a small
// chevron toggle sits bottom-center; tapping it expands the rail (the toggle
// moves above it and flips to chevron-down), tapping again collapses. The
// state is purely manual — independent of the mobile soft keyboard. Cards
// carry inline rename (pencil) and two-tap delete (trash) actions. Scroller
// CSS lives in index.html (.page-rail), mirroring the header toolbar pattern.
export const PageRail: React.FC<PageRailProps> = ({
  pages,
  activePageId,
  themeMode,
  canAdd,
  onSelect,
  onAdd,
  onRename,
  onDelete,
}) => {
  const isMesh = themeMode === 'mesh';
  const isTerminal = themeMode === 'terminal';
  const isVSCode = themeMode === 'vscode';

  const [expanded, setExpanded] = useState(false); // collapsed by default
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const confirmTimerRef = useRef<number | null>(null);
  const activeCardRef = useRef<HTMLDivElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);

  const railRef = useRef<HTMLDivElement>(null);
  const previousCount = useRef(pages.length);
  const pinEnd = useRef(false);
  const pinnedLeft = useRef(0);
  const scrollToEnd = React.useCallback(() => {
    const rail = railRef.current;
    if (!rail) return;
    rail.scrollLeft = rail.scrollWidth;
    pinnedLeft.current = rail.scrollLeft;
  }, []);

  useLayoutEffect(() => {
    const rail = railRef.current;
    const added = pages.length > previousCount.current;
    previousCount.current = pages.length;
    if (!rail) return;
    if (added) {
      pinEnd.current = true;
      scrollToEnd();
      return;
    }

    pinEnd.current = false;
    const activeCard = activeCardRef.current;
    if (activeCard) {
      const railBounds = rail.getBoundingClientRect();
      const cardBounds = activeCard.getBoundingClientRect();
      if (cardBounds.left < railBounds.left || cardBounds.right > railBounds.right) {
        rail.scrollLeft += cardBounds.left < railBounds.left
          ? cardBounds.left - railBounds.left
          : cardBounds.right - railBounds.right;
      }
    }
  }, [activePageId, pages.length, scrollToEnd]);

  // Keep the trailing button in view as the new row and its cards lay out.
  // The user can still swipe back to earlier cards.
  useLayoutEffect(() => {
    const rail = railRef.current;
    const row = rail?.firstElementChild;
    if (!expanded || !rail || !row) return;
    pinEnd.current = true;
    scrollToEnd();
    const observer = new ResizeObserver(() => {
      if (pinEnd.current) scrollToEnd();
    });
    observer.observe(rail);
    observer.observe(row);
    return () => observer.disconnect();
  }, [expanded, scrollToEnd]);

  // Focus + select the title text when inline rename opens
  useEffect(() => {
    if (renamingId) renameInputRef.current?.select();
  }, [renamingId]);

  useEffect(() => () => {
    if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
  }, []);

  const startRename = (page: EditorPage) => {
    if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
    setConfirmDeleteId(null);
    setDraftTitle(page.title);
    setRenamingId(page.id);
  };

  const commitRename = () => {
    if (!renamingId) return;
    const trimmed = draftTitle.trim();
    if (trimmed !== '') onRename(renamingId, trimmed.slice(0, 60));
    setRenamingId(null);
  };

  const cancelRename = () => setRenamingId(null);

  const handleDeleteTap = (id: string) => {
    if (pages.length <= 1) return; // never leave the app without a page
    if (confirmDeleteId === id) {
      // Second tap inside the confirm window → delete for real
      if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
      setConfirmDeleteId(null);
      if (renamingId === id) setRenamingId(null);
      onDelete(id);
      return;
    }
    setConfirmDeleteId(id);
    if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
    confirmTimerRef.current = window.setTimeout(() => setConfirmDeleteId(null), 2500);
  };

  // --- Theme classes ---

  // Outer footer wrapper: collapses to just the toggle button height, so the
  // chevron sits bottom-center of the screen whether the rail is shown or not
  const footerClass = 'relative z-10 flex flex-col items-center shrink-0';

  const toggleBtnClass = `flex h-7 w-14 shrink-0 items-center justify-center cursor-pointer transition-all duration-150 ${
    isMesh
      // Mesh: no text color — inherits the user-set meshTextColor; dim via opacity
      ? 'rounded opacity-70 hover:bg-[#2a5d85]/25 hover:opacity-100'
      : isTerminal
      ? 'text-terminal hover:bg-terminal-green'
      : isVSCode
      ? 'rounded text-[#858585] hover:bg-[#007acc]/15 hover:text-[#3794ff]'
      : 'rounded-lg text-[#999999] hover:bg-[#ffd700]/15 hover:text-[#ffd700]'
  }`;

  const railClass = (() => {
    // No backdrop-filter here: blurred layers inside a touch-scrollable surface
    // break touch dragging (reproduced; the other themes never had it).
    // Mesh: no fill either — the animated gradient shows straight through
    if (isMesh) return 'relative z-10 flex items-center gap-2 px-2 border-t border-[#1e4d6e] shrink-0';
    if (isTerminal) return 'relative z-10 flex items-center gap-2 px-2 border-t-2 border-terminal bg-terminal-black shrink-0';
    if (isVSCode) return 'relative z-10 flex items-center gap-2 px-2 border-t border-[#3c3c3c] bg-[#252526] shrink-0';
    return 'relative z-10 flex items-center gap-2 px-2 border-t border-[#ffd700] bg-[#fffde7] shrink-0';
  })();

  const cardBaseClass =
    'group relative flex h-10 w-32 sm:w-44 shrink-0 items-center gap-1.5 pl-2.5 pr-1.5 text-left transition-all duration-150 cursor-pointer select-none';

  const cardTitleClass = isMesh ? 'font-mono text-xs' : isTerminal ? 'font-terminal text-xs' : isVSCode ? 'font-mono text-xs' : 'font-sans text-xs';

  const snippetClass = `truncate text-[10px] leading-tight ${
    isMesh ? 'font-mono opacity-70' : isTerminal ? 'font-terminal opacity-70' : isVSCode ? 'font-mono opacity-70' : 'font-sans opacity-60'
  }`;

  const getCardClass = (active: boolean) => {
    if (isMesh) {
      // Outline-only cards over the gradient — no fill, no text color (both
      // inherit: gradient stays the background, text follows meshTextColor).
      // No backdrop-filter (it sits inside the touch-scrollable rail and
      // breaks touch dragging)
      return `${cardBaseClass} rounded-md border ${
        active
          ? 'border-[#3d8fc4] bg-[#3d8fc4]/20'
          : 'border-[#1e4d6e] hover:border-[#3d8fc4]'
      }`;
    }
    if (isTerminal) {
      // Terminal theme MUST use the hand-written bright classes: `bg-terminal`
      // is a dark navy override (#001122) and `border-terminal-dim` doesn't
      // exist — both made cards invisible dark-on-dark (same trap as the old
      // workspace dropdown). `bg-terminal-green` = bright blue bg + dark text.
      return `${cardBaseClass} border ${
        active
          ? 'border-terminal bg-terminal-green'
          : 'border-terminal text-terminal hover:bg-terminal-green'
      }`;
    }
    if (isVSCode) {
      return `${cardBaseClass} rounded border ${
        active
          ? 'border-[#007acc] bg-[#094771] text-white'
          : 'border-[#3c3c3c] bg-[#1e1e1e] text-[#cccccc] hover:border-[#007acc]'
      }`;
    }
    return `${cardBaseClass} rounded-lg border ${
      active
        ? 'border-[#ffd700] bg-[#fff3c4] text-[#1a1a1a] shadow-sm'
        : 'border-[#e0e0e0] bg-white text-[#666666] hover:border-[#ffd700]'
    }`;
  };

  // Action buttons sit on the ACTIVE card only: solid bright bg in the other
  // themes (dark-on-bright / white-on-blue / dark-on-gold); mesh inherits the
  // user-set text color over the translucent active-card tint
  const actionBtnClass = `flex h-6 w-6 shrink-0 items-center justify-center rounded transition-all ${
    isMesh
      ? 'opacity-80 hover:bg-[#2a5d85]/40 hover:opacity-100'
      : isTerminal
      ? 'text-[#001122] opacity-70 hover:opacity-100'
      : isVSCode
      ? 'text-white/70 hover:bg-white/20 hover:text-white'
      : 'text-[#1a1a1a]/60 hover:bg-[#1a1a1a]/10 hover:text-[#1a1a1a]'
  }`;

  const renameInputClass = (() => {
    // Mesh: inherits meshTextColor; placeholder dims via opacity
    if (isMesh) return 'min-w-0 flex-1 bg-transparent font-mono text-xs focus:outline-none placeholder:opacity-40';
    if (isTerminal) return 'min-w-0 flex-1 bg-transparent font-terminal text-xs text-[#001122] focus:outline-none placeholder:text-[#001122]/40';
    if (isVSCode) return 'min-w-0 flex-1 bg-transparent font-mono text-xs text-white focus:outline-none placeholder:text-white/40';
    return 'min-w-0 flex-1 bg-transparent font-sans text-xs text-[#1a1a1a] focus:outline-none placeholder:text-[#1a1a1a]/40';
  })();

  const addBtnClass = `flex h-10 w-11 shrink-0 items-center justify-center transition-all duration-150 ${
    isMesh
      ? 'rounded opacity-70 hover:bg-[#2a5d85]/25 hover:opacity-100'
      : isTerminal
      ? 'text-terminal hover:bg-terminal-green'
      : isVSCode
      ? 'rounded text-[#858585] hover:bg-[#007acc]/15 hover:text-[#3794ff]'
      : 'rounded-lg text-[#999999] hover:bg-[#ffd700]/15 hover:text-[#ffd700]'
  } ${canAdd ? 'cursor-pointer' : 'cursor-not-allowed opacity-40'}`;

  const previewOf = (page: EditorPage): string => {
    const firstLine = page.content.split('\n').find((line) => line.trim() !== '');
    if (!firstLine) return isMesh ? '// empty' : isTerminal ? '( empty )' : isVSCode ? '// empty' : 'Empty';
    return firstLine.trim();
  };

  return (
    <div className={footerClass}>
      {/* Collapsed by default: chevron-up expands the rail; while expanded the
          chevron flips to down and moves above the rail, centered */}
      <button
        onClick={() => setExpanded((prev) => !prev)}
        className={toggleBtnClass}
        title={expanded ? 'Hide pages' : 'Show pages'}
        aria-expanded={expanded}
      >
        {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
      </button>
      {expanded && (
        <div className={`${railClass} w-full`}>
          <div
            ref={railRef}
            className="page-rail min-w-0 flex-1"
            onScroll={(event) => {
              if (Math.abs(event.currentTarget.scrollLeft - pinnedLeft.current) > 1) {
                pinEnd.current = false;
              }
            }}
          >
            <div className="page-rail-row flex items-center gap-2 py-2">
              {pages.map((page) => {
                const active = page.id === activePageId;
                const confirming = confirmDeleteId === page.id;
                if (renamingId === page.id) {
                  return (
                    <div key={page.id} className={`${getCardClass(true)} cursor-text`}>
                      <input
                        ref={renameInputRef}
                        value={draftTitle}
                        onChange={(e) => setDraftTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitRename();
                          else if (e.key === 'Escape') cancelRename();
                        }}
                        onBlur={commitRename}
                        placeholder="Page title"
                        maxLength={60}
                        className={renameInputClass}
                      />
                    </div>
                  );
                }
                return (
                  <div
                    key={page.id}
                    ref={active ? activeCardRef : undefined}
                    className={getCardClass(active)}
                    onClick={() => !confirming && onSelect(page.id)}
                    title={active ? page.title : `${page.title} — ${previewOf(page)}`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className={`truncate ${cardTitleClass}`}>{page.title}</div>
                      <div className={snippetClass}>{previewOf(page)}</div>
                    </div>
                    {active && (
                      <>
                        <button
                          className={actionBtnClass}
                          title="Rename page"
                          onClick={(e) => {
                            e.stopPropagation();
                            startRename(page);
                          }}
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          className={`${actionBtnClass} ${
                            confirming
                              ? '!text-red-500 hover:!bg-red-500/20 hover:!text-red-500'
                              : pages.length <= 1
                              ? 'pointer-events-none opacity-30'
                              : ''
                          }`}
                          title={confirming ? 'Tap again to delete' : pages.length <= 1 ? 'Cannot delete the only page' : 'Delete page (tap twice)'}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteTap(page.id);
                          }}
                        >
                          {confirming ? <AlertTriangle className="h-3 w-3" /> : <Trash2 className="h-3 w-3" />}
                        </button>
                      </>
                    )}
                  </div>
                );
              })}
              {/* New page button — always at the end of the row, like Google Docs */}
              <button
                className={addBtnClass}
                onClick={() => canAdd && onAdd()}
                title={canAdd ? 'New page' : `Page limit reached (${pages.length})`}
                disabled={!canAdd}
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
