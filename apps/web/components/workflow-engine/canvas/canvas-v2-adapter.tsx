'use client';

/**
 * CanvasV2Adapter —— 在 page.tsx 的 EngineDefinition (edges: {from, to})
 * 与 WorkflowCanvasV2 store (edges: {source, target}) 之间做形状转换.
 *
 * 设计动机:
 *   - 老 EngineBuilder 与新 WorkflowCanvasV2 都向 page 暴露 EngineDefinition,
 *     但内部 react-flow 用 source/target. 这层 adapter 隔离差异, 让 page 不感知 store.
 *   - 同时把 store hydrate (载入 definition) 与 store toDefinition (变更回写) 拼好.
 *   - readOnly 时不订阅 dirty / 不触发 onChange, 仅静态显示.
 */

import { useEffect, useMemo, useRef } from 'react';
import { useCanvasStore, type CanvasDefinition } from '@/lib/workflow-engine/canvas-store';
import { WorkflowCanvasV2 } from './workflow-canvas-v2';
import type { CatalogAction } from '@/lib/workflow-engine-meta';
import type { WfValidationResult } from '@/lib/api-ext';
import type { EngineDefinition, NodeIssues } from '@/components/workflow/engine-builder';

interface Props {
  catalog: CatalogAction[];
  definition: EngineDefinition;
  /** 编辑时回写 */
  onChange?: (def: EngineDefinition) => void;
  /** 校验报告(节流后) */
  validation?: WfValidationResult | null;
  /** 节点 id → 运行状态(查看 run 时着色) */
  runStatus?: Record<string, string>;
  /** 节点 id → 校验问题(冗余, store 内自己派生; 保留接口兼容) */
  issuesByNode?: Record<string, NodeIssues>;
  readOnly?: boolean;
  saving?: boolean;
  onSave?: () => void;
  onCancel?: () => void;
  onRunFromHere?: (nodeId: string) => void;
  webhookBaseUrl?: string;
  /** 移动端只读预览(隐藏 palette / config / minimap / toolbar; 锁定拖拽 + 连线) */
  mobileViewer?: boolean;
}

/** 把 page 的 EngineDefinition 翻译成 store 用的 CanvasDefinition (source/target) */
function toCanvasDef(def: EngineDefinition): CanvasDefinition {
  return {
    nodes: (def.nodes ?? []).map((n) => ({
      id: n.id,
      type: n.type,
      label: n.label,
      params: { ...(n.params ?? {}) },
      retries: n.retries,
      continueOnError: n.continueOnError,
      timeoutSec: n.timeoutSec,
      colorOverride: n.colorOverride,
      stickyText: n.stickyText,
    })),
    edges: (def.edges ?? []).map((e, i) => ({
      id: `e_${i}_${e.from}_${e.to}`,
      source: e.from,
      target: e.to,
      when: e.when,
    })),
    inputs: def.inputs ?? {},
  };
}

/** 反向:store 的 CanvasDefinition → page 的 EngineDefinition */
function fromCanvasDef(def: CanvasDefinition): EngineDefinition {
  return {
    nodes: def.nodes.map((n) => ({
      id: n.id,
      type: n.type,
      label: n.label,
      params: n.params,
      retries: n.retries,
      continueOnError: n.continueOnError,
      timeoutSec: n.timeoutSec,
      colorOverride: n.colorOverride,
      stickyText: n.stickyText,
    })),
    edges: def.edges.map((e) => ({
      from: e.source,
      to: e.target,
      ...(e.when ? { when: e.when } : {}),
    })),
    inputs: def.inputs,
  };
}

export function CanvasV2Adapter({
  catalog, definition, onChange, validation, runStatus, issuesByNode,
  readOnly, saving, onSave, onCancel, onRunFromHere, webhookBaseUrl, mobileViewer,
}: Props) {
  // 移动端只读模式强制 readOnly + 阻断 onChange
  const effectiveReadOnly = readOnly || mobileViewer;
  const hydrate = useCanvasStore((s) => s.hydrate);
  const setRunStatus = useCanvasStore((s) => s.setRunStatus);
  const setValidation = useCanvasStore((s) => s.setValidation);

  // 仅在 definition 引用变化时 hydrate(避免编辑时自己 onChange 再回流造成抖动)
  const hydratedRef = useRef<EngineDefinition | null>(null);
  useEffect(() => {
    if (hydratedRef.current === definition) return;
    hydrate(toCanvasDef(definition), { readOnly: effectiveReadOnly });
    hydratedRef.current = definition;
  }, [definition, effectiveReadOnly, hydrate]);

  // run / 校验同步到 store(供 minimap + 节点徽章用)
  useEffect(() => { setRunStatus(runStatus ?? {}); }, [runStatus, setRunStatus]);
  useEffect(() => { setValidation(validation ?? null); }, [validation, setValidation]);

  // 订阅 store 变化, 回写为 EngineDefinition
  const storeNodes = useCanvasStore((s) => s.nodes);
  const storeEdges = useCanvasStore((s) => s.edges);
  const storeInputs = useCanvasStore((s) => s.inputs);

  // 不在编辑态时不调 onChange(避免运行查看视图把 inputs 改回 {})
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  useEffect(() => {
    if (effectiveReadOnly || !onChangeRef.current) return;
    // Hydration runs earlier in this effect flush. A render captured before that
    // update must not write its stale (or previous workflow's) snapshot back out.
    const current = useCanvasStore.getState();
    if (storeNodes !== current.nodes || storeEdges !== current.edges || storeInputs !== current.inputs) return;
    const def = fromCanvasDef({
      nodes: storeNodes,
      edges: storeEdges,
      inputs: storeInputs,
    });
    const baseline = fromCanvasDef(toCanvasDef(definition));
    if (JSON.stringify(def) === JSON.stringify(baseline)) return;
    // The parent retains this reference. Recognizing our own update preserves
    // local node positions and undo history instead of rehydrating on each edit.
    hydratedRef.current = def;
    onChangeRef.current(def);
  }, [storeNodes, storeEdges, storeInputs, effectiveReadOnly, definition]);

  const editing = !effectiveReadOnly;

  // lastStepOutputs —— 由父层通过 runStatus 间接传; 这里暂留空 map.
  // (page.tsx 后续若需要按节点回显 outputs, 把 stepOutputs map 传进 props 即可.)
  const lastStepOutputs = useMemo<Record<string, unknown>>(() => ({}), []);

  // 标记 issuesByNode 已被 store 派生过, 这里只是接住 prop 让 page 端类型不变
  void issuesByNode;

  return (
    <div className="h-full min-h-0">
      <WorkflowCanvasV2
        catalog={catalog}
        validation={validation ?? null}
        saving={Boolean(saving)}
        onSave={onSave ?? (() => {})}
        onCancel={onCancel}
        readOnly={effectiveReadOnly}
        editing={editing}
        lastStepOutputs={lastStepOutputs}
        onRunFromHere={onRunFromHere}
        webhookBaseUrl={webhookBaseUrl}
        mobileViewer={mobileViewer}
      />
    </div>
  );
}
