// tests/iwa_totality_manifest.js — KeynoteArchives (629型) の仕様全域分類マニフェスト

/**
 * RichKeynoteExtractor / CanvasRenderer が描画またはレイアウト構築に直接使用する型
 */
export const SUPPORTED_ARCHIVE_TYPES = new Set([
  2, // KN.ShowArchive
  4, // KN.SlideNodeArchive
  5, // KN.SlideArchive
  6, // KN.SlideArchive (master / template alias)
  7, // KN.PlaceholderArchive
  9, // KN.SlideStyleArchive
  12, // KN.PlaceholderArchive (alt ID)
  14, // TSWP.TextualAttachmentArchive
  15, // KN.NoteArchive
  22, // KN.SlideNumberAttachmentArchive
  2001, // TSWP.StorageArchive
  2004, // TSWP.TextualAttachmentArchive
  2005, // TSWP.StorageArchive (alt ID)
  2007, // TSWP.TextualAttachmentArchive
  2008, // TSWP.FootnoteReferenceAttachmentArchive
  2009, // TSWP.TextualAttachmentArchive
  2011, // TSWP.ShapeInfoArchive
  2013, // TSWP.HighlightArchive
  2021, // TSWP.CharacterStyleArchive
  2022, // TSWP.ParagraphStyleArchive
  2023, // TSWP.ListStyleArchive
  2024, // TSWP.ColumnStyleArchive
  2025, // TSWP.ShapeStyleArchive
  2031, // TSWP.PlaceholderSmartFieldArchive
  2032, // TSWP.HyperlinkFieldArchive
  2033, // TSWP.FilenameSmartFieldArchive
  2034, // TSWP.DateTimeSmartFieldArchive
  2042, // TSWP.RubyFieldArchive
  2043, // TSWP.NumberAttachmentArchive
  3004, // TSD.ShapeArchive
  3005, // TSD.ImageArchive
  3006, // TSD.MaskArchive
  3007, // TSD.MovieArchive
  3008, // TSD.GroupArchive
  3009, // TSD.ConnectionLineArchive
  3015, // TSD.ShapeStyleArchive
  3016, // TSD.MediaStyleArchive
  5010, // TSCHPreUFF.ChartStyleArchive
  5011, // TSCHPreUFF.ChartSeriesStyleArchive
  5012, // TSCHPreUFF.ChartAxisStyleArchive
  5013, // TSCHPreUFF.LegendStyleArchive
  5014, // TSCHPreUFF.ChartNonStyleArchive
  5015, // TSCHPreUFF.ChartSeriesNonStyleArchive
  5016, // TSCHPreUFF.ChartAxisNonStyleArchive
  5021, // TSCH.ChartDrawableArchive
  5022, // TSCH_Common.ChartStyleArchive
  5023, // TSCH_Common.ChartNonStyleArchive
  5024, // TSCH_Common.LegendStyleArchive
  5026, // TSCH_Common.ChartAxisStyleArchive
  5027, // TSCH_Common.ChartAxisNonStyleArchive
  5028, // TSCH_Common.ChartSeriesStyleArchive
  5029, // TSCH_Common.ChartSeriesNonStyleArchive
  6000, // TST.TableInfoArchive
  6001, // TST.TableModelArchive
  6002, // TST.Tile
  6003, // TST.TableStyleArchive
  6004, // TST.CellStyleArchive
  6005, // TST.TableDataList
  6006, // TST.HeaderStorageBucket
  6144, // TST.MergeRegionMapArchive
  6201, // TST.TableDataList (alt ID)
  6218, // TST.RichTextPayloadArchive
  6305, // TST.StrokeSidecarArchive
  6306, // TST.StrokeLayerArchive
]);

/**
 * 静的 PDF 描画の直接対象外として安全にスキップ・無視されるメタデータ／履歴／永続化基盤型
 */
export const IGNORED_METADATA_TYPES = new Set([
  1, // KN.DocumentArchive
  3, // KN.UIStateArchive
  10, // KN.ThemeArchive
  11, // KN.PasteboardNativeStorageArchive
  16, // KN.RecordingArchive
  17, // KN.RecordingEventTrackArchive
  18, // KN.RecordingMovieTrackArchive
  19, // KN.ClassicStylesheetRecordArchive
  20, // KN.ClassicThemeRecordArchive
  21, // KN.Soundtrack
  23, // KN.DesktopUILayoutArchive
  162, // KNCmd.InsertBuildDescriptionArchive
  163, // KNCmd.RemoveBuildDescriptionArchive
  170, // KNCmd.UndoObjectArchive
  172, // KN.PrototypeForUndoTemplateChangeArchive
  200, // TSK.DocumentArchive
  201, // TSK.LocalCommandHistory
  205, // TSK.TreeNode
  210, // TSK.ViewStateArchive
  211, // TSK.DocumentSupportArchive
  212, // TSK.AnnotationAuthorArchive
  213, // TSK.AnnotationAuthorStorageArchive
  218, // TSK.CollaborationCommandHistory
  222, // TSK.CustomFormatListArchive
  224, // TSK.InducedCommandCollectionArchive
  226, // TSK.CollaborationDocumentSessionState
  227, // TSK.CollaborationCommandHistoryCoalescingGroup
  228, // TSK.CollaborationCommandHistoryCoalescingGroupNode
  229, // TSK.CollaborationCommandHistoryOriginatingCommandAcknowledgementObserver
  230, // TSK.DocumentSupportCollaborationState
  233, // TSK.FinalCommandPairArchive
  234, // TSK.OutgoingCommandQueueItem
  241, // TSK.NativeContentDescription
  245, // TSK.OperationStorage
  246, // TSK.OperationStorageEntryArray
  247, // TSK.OperationStorageEntryArraySegment
  248, // TSK.BlockDiffsAtCurrentRevisionCommand
  249, // TSK.OutgoingCommandQueue
  250, // TSK.OutgoingCommandQueueSegment
  251, // TSK.PropagatedCommandCollectionArchive
  252, // TSK.LocalCommandHistoryItem
  253, // TSK.LocalCommandHistoryArray
  254, // TSK.LocalCommandHistoryArraySegment
  255, // TSK.CollaborationCommandHistoryItem
  256, // TSK.CollaborationCommandHistoryArray
  257, // TSK.CollaborationCommandHistoryArraySegment
  258, // TSK.PencilAnnotationUIState
  279, // TSK.ActivityAuthorCacheArchive
  280, // TSK.ActivityStreamArchive
  281, // TSK.ActivityArchive
  283, // TSK.ActivityStreamActivityArray
  284, // TSK.ActivityStreamActivityArraySegment
  285, // TSK.ActivityStreamRemovedAuthorAuditorPendingStateArchive
  286, // TSK.ActivityAuthorArchive
  289, // TSK.ActivityCursorCollectionPersistenceWrapperArchive
  400, // TSS.StyleArchive
  401, // TSS.StylesheetArchive
  402, // TSS.ThemeArchive
  600, // TSA.DocumentArchive
  601, // TSA.FunctionBrowserStateArchive
  603, // TSA.ShortcutControllerArchive
  628, // TSA.GalleryItemSetGeometryCommand
  629, // TSA.GalleryItemSetValueCommand
  3047, // TSD.GuideStorageArchive
  3068, // TSD.DrawableContentDescription / metadata
  3083, // TSD.DrawableContentDescription
  3090, // TSD.FreehandDrawingContentDescription
  3091, // TSD.FreehandDrawingToolkitUIState
  4000, // TSCE.CalculationEngineArchive
  4003, // TSCE.NamedReferenceManagerArchive
  4004, // TSCE.TrackedReferenceStoreArchive
  4005, // TSCE.TrackedReferenceArchive
  4007, // TSCE.RemoteDataStoreArchive
  4008, // TSCE.FormulaOwnerDependenciesArchive
  4009, // TSCE.CellRecordTileArchive
  4010, // TSCE.RangePrecedentsTileArchive
  4011, // TSCE.ReferencesToDirtyArchive
  10022, // TSWPCmd.ShapeContentDescription
  11000, // TSP.PasteboardObject
  11006, // TSPArchive.PackageMetadata
  11007, // TSPArchive.PasteboardMetadata
  11008, // TSP.ObjectContainer
  11009, // TSPArchive.ViewStateMetadata
  11010, // TSP.ObjectCollection
  11011, // TSPArchive.DocumentMetadata
  11012, // TSPArchive.SupportMetadata
  11013, // TSPArchive.ObjectSerializationMetadata
  11014, // TSPArchive.DataMetadata
  11015, // TSPArchive.DataMetadataMap
  11016, // TSP.LargeNumberArraySegment
  11017, // TSP.LargeStringArraySegment
  11018, // TSP.LargeLazyObjectArraySegment
  11019, // TSP.LargeNumberArray
  11020, // TSP.LargeStringArray
  11021, // TSP.LargeLazyObjectArray
  11024, // TSP.LargeUUIDArraySegment
  11025, // TSP.LargeUUIDArray
  11026, // TSP.LargeObjectArraySegment
  11027, // TSP.LargeObjectArray
]);

/**
 * 視覚要素・テキスト装飾・高度表/グラフ等であり、現行実装では未レンダリング（非クラッシュ維持対象）の型
 */
export const UNSUPPORTED_VISUAL_TYPES = new Set([
  8, // KN.BuildArchive
  26, // KN.MotionBackgroundStyleArchive
  153, // KN.BuildChunkArchive
  159, // KN.BuildAttributeTupleArchive
  184, // KN.LiveVideoSource
  185, // KN.LiveVideoSourceCollection
  242, // TSD.PencilAnnotationStorageArchive
  623, // TSA.GalleryItem
  633, // TSA.CaptionInfoArchive
  634, // TSA.CaptionPlacementArchive
  2003, // TSWP.DrawableAttachmentArchive
  2006, // TSWP.UIGraphicalAttachment
  2010, // TSWP.TSWPTOCPageNumberAttachmentArchive
  2014, // TSWP.CommentInfoArchive
  2015, // TSWP.EquationInfoArchive
  2016, // TSWP.PencilAnnotationArchive
  2026, // TSWP.TOCEntryStyleArchive
  2035, // TSWP.BookmarkFieldArchive
  2036, // TSWP.MergeSmartFieldArchive
  2037, // TSWP.CitationRecordArchive
  2038, // TSWP.CitationSmartFieldArchive
  2039, // TSWP.UnsupportedHyperlinkFieldArchive
  2040, // TSWP.BibliographySmartFieldArchive
  2041, // TSWP.TOCSmartFieldArchive
  2050, // TSWP.TextStylePresetArchive
  2051, // TSWP.TOCSettingsArchive
  2052, // TSWP.TOCEntryInstanceArchive
  2053, // TSWP_sos.StyleDiffArchive
  2060, // TSWP.ChangeArchive
  2061, // TSK.DeprecatedChangeAuthorArchive
  2062, // TSWP.ChangeSessionArchive
  2240, // TSWP.TOCInfoArchive
  2241, // TSWP.TOCAttachmentArchive
  2242, // TSWP.TOCLayoutHintArchive
  2410, // TSWP.FlowInfoArchive
  2411, // TSWP.FlowInfoContainerArchive
  3002, // TSD.DrawableArchive
  3003, // TSD.ContainerArchive
  3056, // TSD.CommentStorageArchive
  3086, // TSD.PencilAnnotationArchive
  3097, // TSD.StandinCaptionArchive
  5000, // TSCHPreUFF.ChartInfoArchive
  5002, // TSCHPreUFF.ChartGridArchive
  5004, // TSCH.ChartMediatorArchive
  5017, // TSCHPreUFF.LegendNonStyleArchive
  5020, // TSCH.ChartStylePreset
  5025, // TSCH_Common.LegendNonStyleArchive
  5030, // TSCH_Common.ReferenceLineStyleArchive
  5031, // TSCH_Common.ReferenceLineNonStyleArchive
  5129, // TSCH.StylePasteboardDataArchive
  6007, // TST.WPTableInfoArchive
  6008, // TSTStyleProp.TableStylePresetArchive
  6009, // TSTStyleProp.TableStrokePresetArchive
  6010, // TST.ConditionalStyleSetArchive
  6011, // TST.TableDataListSegment
  6031, // TST.CellMapArchive
  6033, // TST.ConcurrentCellMapArchive
  6034, // TST.ConcurrentCellListArchive
  6179, // TST.FormulaEqualsTokenAttachmentArchive
  6181, // TST.TokenAttachmentArchive
  6182, // TST.ExpressionNodeArchive
  6183, // TST.BooleanNodeArchive
  6184, // TST.NumberNodeArchive
  6185, // TST.StringNodeArchive
  6186, // TST.ArrayNodeArchive
  6187, // TST.ListNodeArchive
  6188, // TST.OperatorNodeArchive
  6189, // TST.FunctionNodeArchive
  6190, // TST.DateNodeArchive
  6191, // TST.ReferenceNodeArchive
  6192, // TST.DurationNodeArchive
  6193, // TST.ArgumentPlaceholderNodeArchive
  6194, // TST.PostfixOperatorNodeArchive
  6195, // TST.PrefixOperatorNodeArchive
  6196, // TST.FunctionEndNodeArchive
  6197, // TST.EmptyExpressionNodeArchive
  6198, // TST.LayoutHintArchive
  6199, // TST.CompletionTokenAttachmentArchive
  6204, // TST.HiddenStateFormulaOwnerArchive
  6206, // TST.PopUpMenuModel
  6220, // TST.FilterSetArchive
  6235, // TST.IdentifierNodeArchive
  6247, // TST.TableStyleNetworkArchive
  6264, // TST.CellDiffMapArchive
  6267, // TST.ColumnRowUIDMapArchive
  6273, // TST.CellListArchive
  6297, // TST.LetNodeArchive
  6298, // TST.VariableNodeArchive
  6299, // TST.InNodeArchive
  6302, // TST.DefaultCellStylesContainerArchive
  6316, // TST.SummaryModelArchive
  6317, // TST.SummaryCellVendorArchive
  6318, // TST.CategoryOrderArchive
  6357, // TST.ChangePropagationMapWrapper
  6363, // TST.PencilAnnotationArchive
  6365, // TST.HeaderNameMgrTileArchive
  6366, // TST.HeaderNameMgrArchive
  6367, // TST.CellDiffArray
  6368, // TST.CellDiffArraySegment
  6369, // TST.PivotOrderArchive
  6370, // TST.PivotOwnerArchive
  6372, // TST.CategoryOwnerRefArchive
  6373, // TST.GroupByArchive
  6374, // TST.PivotGroupingColumnOptionsMapArchive
  6382, // TST.GroupByArchive_AggregatorArchive
  6383, // TST.GroupByArchive_GroupNodeArchive
  10011, // TSWP.SectionPlaceholderArchive
  10023, // TSWP.TateChuYokoFieldArchive
  10024, // TSWP.DropCapStyleArchive
]);

/**
 * コマンド・選択状態・トランスフォーマ専用型の判定
 * @param {string} typeName
 * @returns {boolean}
 */
export function isCommandOrSelectionTypeName(typeName) {
  return (
    typeName.startsWith("Command") ||
    typeName.includes("CommandArchive") ||
    typeName.includes("Selection") ||
    typeName.includes("Transformer")
  );
}
