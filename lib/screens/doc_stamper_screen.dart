import 'dart:typed_data';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show rootBundle;
import 'package:flutter_svg/flutter_svg.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:open_filex/open_filex.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:printing/printing.dart';

import '../models/models.dart';
import '../services/pdf_saver.dart';
import '../services/pdf_service.dart';
import '../theme/app_theme.dart';
import '../theme/tokens.dart';
import '../widgets/common.dart';

class DocStamperScreen extends StatefulWidget {
  const DocStamperScreen({super.key});

  @override
  State<DocStamperScreen> createState() => _DocStamperScreenState();
}

class _DocStamperScreenState extends State<DocStamperScreen> {
  // Document state
  String? _docName;
  Uint8List? _docBytes;
  bool _isPdf = true;
  List<Uint8List> _pdfPageImages = [];
  int _currentPageIndex = 0;
  bool _loadingDoc = false;

  // Stamp state
  String? _stampFileName;
  Uint8List? _stampBytes;
  String? _stampSvgText;
  Uint8List? _stampPreviewBytes;

  // Signature state
  String? _signFileName;
  Uint8List? _signBytes;
  String? _signSvgText;
  Uint8List? _signPreviewBytes;

  // Placement state (Default: Stamp on right, Sign on left)
  final StampPlacement _placement = StampPlacement(
    stampX: 0.55,
    stampY: 0.65,
    stampSize: 95,
    showStamp: true,
    signX: 0.15,
    signY: 0.68,
    signSize: 95,
    showSign: true,
  );

  bool _isExporting = false;

  @override
  void initState() {
    super.initState();
    _loadDefaultAssets();
  }

  Future<Uint8List?> _convertSvgToPngBytes(String svgString, {double size = 300}) async {
    try {
      final pdf = pw.Document();
      pdf.addPage(
        pw.Page(
          pageFormat: PdfPageFormat(size, size),
          margin: pw.EdgeInsets.zero,
          build: (context) => pw.Center(
            child: pw.SvgImage(svg: svgString, width: size, height: size),
          ),
        ),
      );
      final pdfBytes = await pdf.save();
      final rasters = await Printing.raster(pdfBytes, dpi: 150).toList();
      if (rasters.isNotEmpty) {
        return await rasters.first.toPng();
      }
    } catch (e) {
      debugPrint('Error converting SVG to PNG: $e');
    }
    return null;
  }

  Future<void> _loadDefaultAssets() async {
    try {
      final stampSvg = await rootBundle.loadString('assets/nnt-stamp.svg');
      if (mounted) setState(() => _stampSvgText = stampSvg);
    } catch (e) {
      debugPrint('Error loading default stamp asset: $e');
    }

    try {
      final signSvg = await rootBundle.loadString('assets/sign.svg');
      if (mounted) setState(() => _signSvgText = signSvg);
    } catch (e) {
      debugPrint('Error loading default sign asset: $e');
    }
  }

  /// file_picker 12 dropped PlatformFile.extension; derive it from the name.
  String? _extensionOf(String fileName) {
    final dot = fileName.lastIndexOf('.');
    if (dot == -1 || dot == fileName.length - 1) return null;
    return fileName.substring(dot + 1).toLowerCase();
  }

  Future<void> _pickDocument() async {
    final files = await FilePicker.pickFiles(
      type: FileType.custom,
      allowedExtensions: ['pdf', 'png', 'jpg', 'jpeg'],
    );

    if (files.isEmpty) return;
    final file = files.first;
    Uint8List? bytes;
    try {
      bytes = await file.readAsBytes();
    } catch (e) {
      debugPrint('Error reading file: $e');
    }

    if (bytes == null) {
      if (mounted) showSnack(context, 'Unable to read selected document');
      return;
    }

    setState(() {
      _loadingDoc = true;
      _docName = file.name;
      _docBytes = bytes;
      _isPdf = _extensionOf(file.name) == 'pdf';
      _currentPageIndex = 0;
      _placement.pageIndex = 0;
    });

    if (_isPdf) {
      try {
        final pages = await Printing.raster(bytes, dpi: 120).toList();
        final pngs = <Uint8List>[];
        for (final page in pages) {
          final png = await page.toPng();
          pngs.add(png);
        }
        if (mounted) {
          setState(() {
            _pdfPageImages = pngs;
            _loadingDoc = false;
          });
        }
      } catch (e) {
        if (mounted) {
          setState(() => _loadingDoc = false);
          showSnack(context, 'Error rendering PDF preview: $e');
        }
      }
    } else {
      if (mounted) {
        setState(() => _loadingDoc = false);
      }
    }
  }

  Future<void> _pickStamp() async {
    final files = await FilePicker.pickFiles(
      type: FileType.custom,
      allowedExtensions: ['png', 'jpg', 'jpeg', 'svg'],
    );

    if (files.isEmpty) return;
    final file = files.first;
    Uint8List? bytes;
    try {
      bytes = await file.readAsBytes();
    } catch (_) {}
    if (bytes == null) return;

    final ext = _extensionOf(file.name);
    Uint8List? previewPng;
    if (ext == 'svg') {
      final svgText = String.fromCharCodes(bytes);
      _stampSvgText = svgText;
      _stampBytes = null;
      previewPng = await _convertSvgToPngBytes(svgText);
    } else {
      _stampBytes = bytes;
      _stampSvgText = null;
      previewPng = bytes;
    }

    setState(() {
      _stampFileName = file.name;
      _stampPreviewBytes = previewPng ?? _stampPreviewBytes;
      _placement.showStamp = true;
    });
    if (mounted) showSnack(context, 'Custom stamp uploaded!');
  }

  Future<void> _pickSignature() async {
    final files = await FilePicker.pickFiles(
      type: FileType.custom,
      allowedExtensions: ['png', 'jpg', 'jpeg', 'svg'],
    );

    if (files.isEmpty) return;
    final file = files.first;
    Uint8List? bytes;
    try {
      bytes = await file.readAsBytes();
    } catch (_) {}
    if (bytes == null) return;

    final ext = _extensionOf(file.name);
    Uint8List? previewPng;
    if (ext == 'svg') {
      final svgText = String.fromCharCodes(bytes);
      _signSvgText = svgText;
      _signBytes = null;
      previewPng = await _convertSvgToPngBytes(svgText);
    } else {
      _signBytes = bytes;
      _signSvgText = null;
      previewPng = bytes;
    }

    setState(() {
      _signFileName = file.name;
      _signPreviewBytes = previewPng ?? _signPreviewBytes;
      _placement.showSign = true;
    });
    if (mounted) showSnack(context, 'Custom signature uploaded!');
  }

  Future<void> _exportStampedPdf() async {
    if (_docBytes == null) {
      showSnack(context, 'Please upload a document first');
      return;
    }

    setState(() => _isExporting = true);
    try {
      final stampedBytes = await PdfService.stampPdfDocument(
        docBytes: _docBytes!,
        isPdf: _isPdf,
        placement: _placement,
        stampBytes: _stampBytes,
        stampSvg: _stampSvgText,
        signBytes: _signBytes,
        signSvg: _signSvgText,
      );

      final outName = 'Stamped_${_docName ?? "document.pdf"}'.replaceAll(RegExp(r'\.[^.]+$'), '.pdf');
      final path = await PdfSaver.saveAndOpen(stampedBytes, outName);

      if (mounted) {
        setState(() => _isExporting = false);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('Document stamped and saved: $path'),
            backgroundColor: AppTheme.green,
            action: SnackBarAction(
              label: 'Open',
              textColor: Colors.white,
              onPressed: () => OpenFilex.open(path),
            ),
          ),
        );
      }
    } catch (e) {
      if (mounted) {
        setState(() => _isExporting = false);
        showSnack(context, 'Error exporting stamped document: $e');
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final isWide = MediaQuery.of(context).size.width >= AppMobile.mediumMax;
    final uploadButton = ElevatedButton.icon(
      onPressed: _pickDocument,
      icon: const Icon(Icons.upload_file_rounded, size: 18),
      label: Text(_docBytes == null ? 'Upload Document' : 'Change Document'),
      style: ElevatedButton.styleFrom(
        backgroundColor: AppTheme.primary,
        foregroundColor: Colors.white,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
      ),
    );
    final exportButton = ElevatedButton.icon(
      onPressed: _isExporting ? null : _exportStampedPdf,
      icon: _isExporting
          ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
          : const Icon(Icons.download_rounded, size: 18),
      label: Text(_isExporting ? 'Stamping…' : 'Export PDF'),
      style: ElevatedButton.styleFrom(
        backgroundColor: AppTheme.green,
        foregroundColor: Colors.white,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
      ),
    );

    return Scaffold(
      backgroundColor: AppTheme.bg,
      appBar: AppBar(
        title: const Text('Document Stamper & Signer', style: TextStyle(fontWeight: FontWeight.bold)),
        backgroundColor: AppTheme.surface,
        elevation: 0,
        actions: !isWide
            ? null
            : [
                Padding(padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8), child: uploadButton),
                if (_docBytes != null) Padding(padding: const EdgeInsets.fromLTRB(0, 8, 16, 8), child: exportButton),
              ],
      ),
      body: _docBytes == null
          ? _buildEmptyState()
          : isWide
              ? Row(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    SizedBox(width: 320, child: _buildControlPanel()),
                    Expanded(
                      child: Center(
                        child: Padding(
                          padding: const EdgeInsets.all(16),
                          child: _loadingDoc
                              ? const CircularProgressIndicator()
                              : SingleChildScrollView(child: _buildInteractiveCanvas()),
                        ),
                      ),
                    ),
                  ],
                )
              : SingleChildScrollView(
                  padding: const EdgeInsets.all(AppSpace.lg),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      _loadingDoc
                          ? const Padding(
                              padding: EdgeInsets.all(40),
                              child: Center(child: CircularProgressIndicator()))
                          : Center(child: _buildInteractiveCanvas()),
                      const SizedBox(height: AppSpace.lg),
                      _buildControlPanel(),
                    ],
                  ),
                ),
      bottomNavigationBar: (!isWide && _docBytes != null)
          ? DocumentActionBar(actions: [uploadButton, exportButton])
          : null,
    );
  }

  Widget _buildControlPanel() {
    return Card(
                    margin: const EdgeInsets.all(16),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                    elevation: 1,
                    child: SingleChildScrollView(
                      padding: const EdgeInsets.all(16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          _sectionHeader('Document'),
                          const SizedBox(height: 6),
                          Container(
                            padding: const EdgeInsets.all(12),
                            decoration: BoxDecoration(
                              color: AppTheme.bg,
                              borderRadius: BorderRadius.circular(8),
                            ),
                            child: Row(
                              children: [
                                Icon(_isPdf ? Icons.picture_as_pdf_rounded : Icons.image_rounded, color: AppTheme.primary, size: 24),
                                const SizedBox(width: 10),
                                Expanded(
                                  child: Text(
                                    _docName ?? 'Selected Document',
                                    style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                ),
                              ],
                            ),
                          ),
                          if (_isPdf && _pdfPageImages.length > 1) ...[
                            const SizedBox(height: 12),
                            Row(
                              mainAxisAlignment: MainAxisAlignment.spaceBetween,
                              children: [
                                Text('Page ${_currentPageIndex + 1} of ${_pdfPageImages.length}',
                                    style: const TextStyle(fontSize: 12, fontWeight: FontWeight.bold)),
                                Row(
                                  children: [
                                    IconButton(
                                      icon: const Icon(Icons.chevron_left_rounded),
                                      onPressed: _currentPageIndex > 0
                                          ? () => setState(() {
                                                _currentPageIndex--;
                                                _placement.pageIndex = _currentPageIndex;
                                              })
                                          : null,
                                    ),
                                    IconButton(
                                      icon: const Icon(Icons.chevron_right_rounded),
                                      onPressed: _currentPageIndex < _pdfPageImages.length - 1
                                          ? () => setState(() {
                                                _currentPageIndex++;
                                                _placement.pageIndex = _currentPageIndex;
                                              })
                                          : null,
                                    ),
                                  ],
                                ),
                              ],
                            ),
                          ],
                          const Divider(height: 30),

                          // Stamp Controls
                          Row(
                            mainAxisAlignment: MainAxisAlignment.spaceBetween,
                            children: [
                              _sectionHeader('Company Stamp'),
                              Switch(
                                value: _placement.showStamp,
                                activeTrackColor: Colors.redAccent.withValues(alpha: 0.4),
                                activeThumbColor: Colors.redAccent,
                                onChanged: (v) => setState(() => _placement.showStamp = v),
                              ),
                            ],
                          ),
                          const SizedBox(height: 6),
                          OutlinedButton.icon(
                            onPressed: _pickStamp,
                            icon: const Icon(Icons.upload, size: 16),
                            label: Text(_stampFileName == null ? 'Upload Custom Stamp' : 'Change Stamp'),
                            style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(40)),
                          ),
                          if (_stampFileName != null)
                            Padding(
                              padding: const EdgeInsets.only(top: 6),
                              child: Text('Uploaded: $_stampFileName', style: const TextStyle(fontSize: 11, color: Colors.grey)),
                            ),
                          if (_placement.showStamp) ...[
                            const SizedBox(height: 12),
                            Text('Stamp Size: ${_placement.stampSize.toInt()} px', style: const TextStyle(fontSize: 12)),
                            Slider(
                              value: _placement.stampSize,
                              min: 40,
                              max: 200,
                              activeColor: Colors.redAccent,
                              onChanged: (v) => setState(() => _placement.stampSize = v),
                            ),
                          ],
                          const Divider(height: 30),

                          // Signature Controls
                          Row(
                            mainAxisAlignment: MainAxisAlignment.spaceBetween,
                            children: [
                              _sectionHeader('Signature'),
                              Switch(
                                value: _placement.showSign,
                                activeTrackColor: AppTheme.green.withValues(alpha: 0.4),
                                activeThumbColor: AppTheme.green,
                                onChanged: (v) => setState(() => _placement.showSign = v),
                              ),
                            ],
                          ),
                          const SizedBox(height: 6),
                          OutlinedButton.icon(
                            onPressed: _pickSignature,
                            icon: const Icon(Icons.upload, size: 16),
                            label: Text(_signFileName == null ? 'Upload Custom Signature' : 'Change Signature'),
                            style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(40)),
                          ),
                          if (_signFileName != null)
                            Padding(
                              padding: const EdgeInsets.only(top: 6),
                              child: Text('Uploaded: $_signFileName', style: const TextStyle(fontSize: 11, color: Colors.grey)),
                            ),
                          if (_placement.showSign) ...[
                            const SizedBox(height: 12),
                            Text('Signature Size: ${_placement.signSize.toInt()} px', style: const TextStyle(fontSize: 12)),
                            Slider(
                              value: _placement.signSize,
                              min: 40,
                              max: 200,
                              activeColor: AppTheme.green,
                              onChanged: (v) => setState(() => _placement.signSize = v),
                            ),
                          ],
                          const SizedBox(height: 20),
                          Container(
                            padding: const EdgeInsets.all(12),
                            decoration: BoxDecoration(
                              color: AppTheme.blue.withValues(alpha: 0.08),
                              borderRadius: BorderRadius.circular(8),
                              border: Border.all(color: AppTheme.blue.withValues(alpha: 0.3)),
                            ),
                            child: Row(
                              children: [
                                Icon(Icons.touch_app, color: AppTheme.blue, size: 20),
                                const SizedBox(width: 8),
                                Expanded(
                                  child: Text(
                                    'Drag the red Stamp image or green Signature image anywhere on the document to position them!',
                                    style: TextStyle(fontSize: 11, color: AppTheme.blue, fontWeight: FontWeight.w500),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                    ),
    );
  }

  Widget _buildEmptyState() {
    return Center(
      child: Card(
        margin: const EdgeInsets.all(32),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        elevation: 2,
        child: Container(
          constraints: const BoxConstraints(maxWidth: 480),
          padding: const EdgeInsets.all(36),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                padding: const EdgeInsets.all(20),
                decoration: BoxDecoration(
                  color: AppTheme.primary.withValues(alpha: 0.1),
                  shape: BoxShape.circle,
                ),
                child: Icon(Icons.verified_rounded, size: 56, color: AppTheme.primary),
              ),
              const SizedBox(height: 20),
              const Text(
                'Upload Document to Stamp',
                style: TextStyle(fontSize: 20, fontWeight: FontWeight.bold),
              ),
              const SizedBox(height: 8),
              Text(
                'Upload any PDF or image document from your computer, then drag and drop your official stamp and signature onto it.',
                textAlign: TextAlign.center,
                style: TextStyle(color: AppTheme.muted, fontSize: 13),
              ),
              const SizedBox(height: 24),
              ElevatedButton.icon(
                onPressed: _pickDocument,
                icon: const Icon(Icons.upload_file_rounded),
                label: const Text('Select Document File'),
                style: ElevatedButton.styleFrom(
                  backgroundColor: AppTheme.primary,
                  foregroundColor: Colors.white,
                  padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 14),
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildInteractiveCanvas() {
    Widget bgWidget;

    if (_isPdf && _pdfPageImages.isNotEmpty) {
      bgWidget = Image.memory(
        _pdfPageImages[_currentPageIndex],
        fit: BoxFit.contain,
      );
    } else if (!_isPdf && _docBytes != null) {
      bgWidget = Image.memory(
        _docBytes!,
        fit: BoxFit.contain,
      );
    } else {
      bgWidget = Container(
        width: 500,
        height: 700,
        color: Colors.white,
        child: const Center(child: Text('Loading document preview…')),
      );
    }

    return Container(
      decoration: BoxDecoration(
        color: Colors.white,
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.15),
            blurRadius: 16,
            offset: const Offset(0, 4),
          ),
        ],
        borderRadius: BorderRadius.circular(8),
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(8),
        // No IntrinsicWidth/IntrinsicHeight here -- those force the Stack to
        // the PDF page image's native pixel size (often ~1000px for an A4
        // page), ignoring the bounded width this canvas is actually given.
        // A plain Image with BoxFit.contain already scales itself correctly
        // to whatever width its ancestor (SingleChildScrollView, here)
        // provides, deriving height from the image's own aspect ratio.
        child: Stack(
              clipBehavior: Clip.none,
              children: [
                bgWidget,
                Positioned.fill(
                  child: LayoutBuilder(
                    builder: (context, constraints) {
                      final cWidth = constraints.maxWidth;
                      final cHeight = constraints.maxHeight;

                      return Stack(
                        clipBehavior: Clip.none,
                        children: [
                          // Draggable Stamp Overlay with Real Stamp Image
                          if (_placement.showStamp)
                            Positioned(
                              left: _placement.stampX * cWidth,
                              top: _placement.stampY * cHeight,
                              child: GestureDetector(
                                onPanUpdate: (details) {
                                  if (cWidth > 0 && cHeight > 0) {
                                    setState(() {
                                      _placement.canvasWidth = cWidth;
                                      _placement.canvasHeight = cHeight;
                                      _placement.stampX = (_placement.stampX + details.delta.dx / cWidth).clamp(0.0, 1.0 - _placement.relativeStampWidth);
                                      _placement.stampY = (_placement.stampY + details.delta.dy / cHeight).clamp(0.0, 1.0 - _placement.relativeStampHeight);
                                    });
                                  }
                                },
                                child: Container(
                                  width: _placement.stampSize,
                                  height: _placement.stampSize,
                                  decoration: BoxDecoration(
                                    border: Border.all(color: Colors.redAccent, width: 2),
                                    color: Colors.redAccent.withValues(alpha: 0.08),
                                    borderRadius: BorderRadius.circular(8),
                                    boxShadow: [
                                      BoxShadow(color: Colors.redAccent.withValues(alpha: 0.3), blurRadius: 8),
                                    ],
                                  ),
                                  child: Stack(
                                    children: [
                                      Center(
                                        child: _stampSvgText != null
                                            ? Padding(
                                                padding: const EdgeInsets.all(4),
                                                child: SvgPicture.string(
                                                  _stampSvgText!,
                                                  width: _placement.stampSize * 0.90,
                                                  height: _placement.stampSize * 0.90,
                                                  fit: BoxFit.contain,
                                                ),
                                              )
                                            : (_stampPreviewBytes != null
                                                ? Padding(
                                                    padding: const EdgeInsets.all(4),
                                                    child: Image.memory(
                                                      _stampPreviewBytes!,
                                                      width: _placement.stampSize * 0.90,
                                                      height: _placement.stampSize * 0.90,
                                                      fit: BoxFit.contain,
                                                    ),
                                                  )
                                                : Column(
                                                    mainAxisAlignment: MainAxisAlignment.center,
                                                    children: [
                                                      const Icon(LucideIcons.stamp, color: Colors.redAccent, size: 28),
                                                      const SizedBox(height: 2),
                                                      Text(
                                                        'STAMP',
                                                        textAlign: TextAlign.center,
                                                        style: TextStyle(color: Colors.redAccent.shade700, fontSize: 9, fontWeight: FontWeight.w900),
                                                      ),
                                                    ],
                                                  )),
                                      ),
                                      Positioned(
                                        top: 0,
                                        left: 0,
                                        child: Container(
                                          padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 2),
                                          decoration: const BoxDecoration(
                                            color: Colors.redAccent,
                                            borderRadius: BorderRadius.only(topLeft: Radius.circular(6), bottomRight: Radius.circular(6)),
                                          ),
                                          child: const Row(
                                            mainAxisSize: MainAxisSize.min,
                                            children: [
                                              Icon(Icons.drag_indicator, color: Colors.white, size: 10),
                                              SizedBox(width: 2),
                                              Text('STAMP', style: TextStyle(color: Colors.white, fontSize: 9, fontWeight: FontWeight.bold)),
                                            ],
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                            ),

                          // Draggable Signature Overlay with Real Signature Image
                          if (_placement.showSign)
                            Positioned(
                              left: _placement.signX * cWidth,
                              top: _placement.signY * cHeight,
                              child: GestureDetector(
                                onPanUpdate: (details) {
                                  if (cWidth > 0 && cHeight > 0) {
                                    setState(() {
                                      _placement.canvasWidth = cWidth;
                                      _placement.canvasHeight = cHeight;
                                      _placement.signX = (_placement.signX + details.delta.dx / cWidth).clamp(0.0, 1.0 - _placement.relativeSignWidth);
                                      _placement.signY = (_placement.signY + details.delta.dy / cHeight).clamp(0.0, 1.0 - _placement.relativeSignHeight);
                                    });
                                  }
                                },
                                child: Container(
                                  width: _placement.signSize,
                                  height: _placement.signSize,
                                  decoration: BoxDecoration(
                                    border: Border.all(color: AppTheme.green, width: 2),
                                    color: AppTheme.green.withValues(alpha: 0.08),
                                    borderRadius: BorderRadius.circular(8),
                                    boxShadow: [
                                      BoxShadow(color: AppTheme.green.withValues(alpha: 0.3), blurRadius: 8),
                                    ],
                                  ),
                                  child: Stack(
                                    children: [
                                      Center(
                                        child: _signSvgText != null
                                            ? Padding(
                                                padding: const EdgeInsets.all(4),
                                                child: SvgPicture.string(
                                                  _signSvgText!,
                                                  width: _placement.signSize * 0.90,
                                                  height: _placement.signSize * 0.90,
                                                  fit: BoxFit.contain,
                                                ),
                                              )
                                            : (_signPreviewBytes != null
                                                ? Padding(
                                                    padding: const EdgeInsets.all(4),
                                                    child: Image.memory(
                                                      _signPreviewBytes!,
                                                      width: _placement.signSize * 0.90,
                                                      height: _placement.signSize * 0.90,
                                                      fit: BoxFit.contain,
                                                    ),
                                                  )
                                                : Column(
                                                    mainAxisAlignment: MainAxisAlignment.center,
                                                    children: [
                                                      Icon(LucideIcons.pencil, color: AppTheme.green, size: 28),
                                                      const SizedBox(height: 2),
                                                      Text(
                                                        'SIGNATURE',
                                                        textAlign: TextAlign.center,
                                                        style: TextStyle(color: AppTheme.green, fontSize: 8, fontWeight: FontWeight.w900),
                                                      ),
                                                    ],
                                                  )),
                                      ),
                                      Positioned(
                                        top: 0,
                                        left: 0,
                                        child: Container(
                                          padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 2),
                                          decoration: BoxDecoration(
                                            color: AppTheme.green,
                                            borderRadius: const BorderRadius.only(topLeft: Radius.circular(6), bottomRight: Radius.circular(6)),
                                          ),
                                          child: const Row(
                                            mainAxisSize: MainAxisSize.min,
                                            children: [
                                              Icon(Icons.drag_indicator, color: Colors.white, size: 10),
                                              SizedBox(width: 2),
                                              Text('SIGN', style: TextStyle(color: Colors.white, fontSize: 9, fontWeight: FontWeight.bold)),
                                            ],
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                            ),
                        ],
                      );
                    },
                  ),
                ),
              ],
            ),
      ),
    );
  }

  Widget _sectionHeader(String title) {
    return Text(
      title,
      style: TextStyle(fontWeight: FontWeight.bold, fontSize: 14, color: AppTheme.darkColor),
    );
  }
}
