// src/shared/style_tri_state.ts — 3値スタイル継承 (undefined/null/値) と Protobuf 共通アクセサ

import type {
  IwaData,
  IwaRef,
  IworkMessage,
  IworkObjectEntry,
  IworkObjectMap,
  RgbColor,
} from "../types.ts";

/**
 * 参照オブジェクトから文字列 ID を取り出す
 */
export function refId(ref: IwaRef | null | undefined): string | undefined {
  return ref?.identifier == null ? undefined : String(ref.identifier);
}

/**
 * Keynote カラー構造体を rgba() 文字列へ変換する
 */
export function toRgba(color: RgbColor | null | undefined): string | undefined {
  if (!color || ![color.r, color.g, color.b].every(Number.isFinite)) {
    return undefined;
  }
  const ch = (v: number | undefined): number =>
    Math.round(Math.min(1, Math.max(0, Number(v))) * 255);
  const alpha = Number.isFinite(color.a) ? Math.min(1, Math.max(0, Number(color.a))) : 1;
  return `rgba(${ch(color.r)}, ${ch(color.g)}, ${ch(color.b)}, ${alpha})`;
}

/**
 * オブジェクトの Geometry を取得する
 */
export function getGeometry(data: IwaData | null | undefined): IwaData | undefined {
  return (
    data?.super?.geometry || data?.super?.super?.geometry || data?.super?.super?.super?.geometry
  );
}

/**
 * PathSource を取得する (2011 ShapeInfo や 3009 ConnectionLine は data.super.pathsource に格納される)
 */
export function getPathSource(data: IwaData | null | undefined): IwaData | undefined {
  return data?.pathsource || data?.super?.pathsource || data?.super?.super?.pathsource;
}

/**
 * Storage 参照 ID を取得する
 */
export function getStorageId(data: IwaData | null | undefined): string | undefined {
  return (
    refId(data?.ownedStorage) ||
    refId(data?.deprecatedStorage) ||
    refId(data?.super?.ownedStorage) ||
    refId(data?.super?.deprecatedStorage)
  );
}

/**
 * Style 参照 ID を取得する
 */
export function getStyleId(data: IwaData | null | undefined): string | undefined {
  return (
    refId(data?.style) ||
    refId(data?.super?.style) ||
    refId(data?.super?.super?.style) ||
    refId(data?.super?.super?.super?.style)
  );
}

/**
 * 描画オブジェクトの style 参照 ID をオブジェクト単位で解決する
 * TSD.GroupArchive (3008) 等のスタイル参照は同居する別メッセージに載る場合があるため走査する
 */
export function getObjectStyleId(
  objEntry: IworkObjectEntry | null | undefined,
  primaryData: IwaData | null | undefined,
): string | undefined {
  const direct = getStyleId(primaryData);
  if (direct) return direct;
  for (const m of objEntry?.messages || []) {
    const id = getStyleId(m?.data);
    if (id) return id;
  }
  return undefined;
}

/**
 * スタイル継承親 ID を取得する
 */
export function getParentStyleId(data: IwaData | null | undefined): string | undefined {
  return (
    refId(data?.super?.parent) ||
    refId(data?.super?.super?.parent) ||
    refId(data?.super?.super?.super?.parent)
  );
}

/**
 * 循環参照を防ぎながら親→子の順でスタイル継承チェーンを走査する
 */
export function walkStyleChain<T extends Record<string, unknown>>(
  un: IworkObjectMap,
  styleId: string | undefined,
  predicate: (msg: IworkMessage) => boolean,
  onNode: (state: T, msgs: IworkMessage[]) => void,
  initialState: T | (() => T),
  visited: Set<string> = new Set(),
): T {
  const makeInitial = (): T =>
    typeof initialState === "function" ? initialState() : { ...initialState };
  if (!styleId || visited.has(styleId)) {
    return makeInitial();
  }
  visited.add(styleId);

  const entry = un.get(styleId);
  const msgs = (entry?.messages || []).filter((m) => predicate(m));
  if (msgs.length === 0) {
    return makeInitial();
  }

  const parentId = msgs.map((m) => getParentStyleId(m.data)).find(Boolean);
  const state = walkStyleChain(un, parentId, predicate, onNode, initialState, visited);
  onNode(state, msgs);
  return state;
}

/**
 * 3値ルール (nullFlag===true → null クリア、値あり → 変換後代入、未指定 → 変更なし) でプロパティを適用する
 */
export function applyNullableProp(
  target: IwaData,
  key: string,
  nullFlag: boolean | undefined,
  rawValue: unknown,
  transform?: (val: IwaData[string]) => unknown,
): void {
  if (nullFlag === true) {
    target[key] = null;
    return;
  }
  if (rawValue !== undefined && rawValue !== null) {
    const val = transform ? transform(rawValue) : rawValue;
    if (val !== undefined) target[key] = val;
  }
}

/**
 * 複数の3値スタイルオブジェクトを左から右へマージする
 * undefined は無視して前値を保持し、null は明示クリアとして上書き保持する
 */
export function mergeTriStateObject(...sources: Array<IwaData | null | undefined>): IwaData {
  const out: IwaData = {};
  for (const src of sources) {
    if (!src || typeof src !== "object") continue;
    for (const [key, val] of Object.entries(src)) {
      if (val !== undefined) out[key] = val;
    }
  }
  return out;
}

/**
 * 4辺別の3値罫線マップ (undefined=未設定, null=明示「罫線なし」, obj=有効罫線) を確定する
 * - 明示設定なし: null (既定枠線フォールバック対象)
 * - 明示設定あり & 有効辺あり: 有効辺のみを保持したオブジェクト
 * - 明示設定あり & 全辺 null: {} (無枠セルとして strokeRect フォールバックを抑止)
 */
export function materializeBorders(
  borderMap: Record<string, IwaData | null | undefined> | null | undefined,
  hasExplicitBorders: boolean,
): Record<string, IwaData> | null {
  if (!hasExplicitBorders || !borderMap || typeof borderMap !== "object") return null;
  const out: Record<string, IwaData> = {};
  for (const side of ["top", "right", "bottom", "left"]) {
    const b = borderMap[side];
    if (b && typeof b === "object") {
      out[side] = b;
    }
  }
  return out;
}
