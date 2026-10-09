import 'package:cached_network_image/cached_network_image.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import '../../models/models.dart';
import '../../services/database.dart';
import '../../theme/app_theme.dart';
import '../../widgets/common.dart';

/// Per-org branding: template choice, bilingual name, accent color, and the
/// logo/stamp/signature/letterhead assets pdf_service.dart renders from.
class BrandingSection extends StatefulWidget {
  const BrandingSection({super.key});
  @override
  State<BrandingSection> createState() => _BrandingSectionState();
}

class _BrandingSectionState extends State<BrandingSection> {
  static const int _maxFileBytes = 5 * 1024 * 1024;

  Organization? _org;
  bool _loading = true;
  bool _saving = false;
  String? _error;
  String? _uploadingAsset;

  late final TextEditingController _nameArabic;
  late final TextEditingController _brandColor;
  late String _template;

  @override
  void initState() {
    super.initState();
    _nameArabic = TextEditingController();
    _brandColor = TextEditingController();
    _template = 'letterhead';
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final org = await Database.getOrganization() ?? Organization();
      _nameArabic.text = org.nameArabic;
      _brandColor.text = org.brandColor;
      _template = org.defaultPdfTemplate;
      if (!mounted) return;
      setState(() {
        _org = org;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.toString();
        _loading = false;
      });
    }
  }

  @override
  void dispose() {
    _nameArabic.dispose();
    _brandColor.dispose();
    super.dispose();
  }

  Color _parseHex(String hex) {
    final h = hex.trim().replaceAll('#', '');
    if (h.length != 6) return const Color(0xFF0F3284);
    final parsed = int.tryParse(h, radix: 16);
    if (parsed == null) return const Color(0xFF0F3284);
    return Color(0xFF000000 | parsed);
  }

  String _mimeFor(String ext) {
    switch (ext) {
      case 'jpg':
      case 'jpeg':
        return 'image/jpeg';
      case 'png':
        return 'image/png';
      case 'webp':
        return 'image/webp';
      case 'gif':
        return 'image/gif';
      default:
        return 'image/png';
    }
  }

  Future<void> _uploadAsset(String assetType) async {
    final files = await FilePicker.pickFiles(type: FileType.image);
    if (files.isEmpty) return;
    final file = files.first;
    Uint8List? bytes;
    try {
      bytes = await file.readAsBytes();
    } catch (e) {
      debugPrint('[Branding] Failed to read bytes: $e');
    }
    if (bytes == null) {
      if (mounted) showSnack(context, 'Could not read file data');
      return;
    }
    if (bytes.length > _maxFileBytes) {
      if (mounted) {
        showSnack(context, 'File too large (${(bytes.length / 1024 / 1024).toStringAsFixed(1)} MB) — max is 5 MB');
      }
      return;
    }
    final dot = file.name.lastIndexOf('.');
    final ext = (dot == -1 || dot == file.name.length - 1) ? 'png' : file.name.substring(dot + 1).toLowerCase();
    setState(() => _uploadingAsset = assetType);
    try {
      final saved = await Database.uploadBrandingAsset(
        assetType: assetType,
        bytes: bytes,
        filename: file.name,
        contentType: _mimeFor(ext),
      );
      if (!mounted) return;
      setState(() {
        // Patch only the uploaded field -- `_org` may already carry
        // not-yet-saved edits (template choice) that a wholesale
        // reassignment from the server response would silently drop.
        switch (assetType) {
          case 'logo':
            _org!.logoUrl = saved.logoUrl;
            break;
          case 'stamp':
            _org!.stampUrl = saved.stampUrl;
            break;
          case 'signature':
            _org!.signatureUrl = saved.signatureUrl;
            break;
          case 'letterhead':
            _org!.letterheadUrl = saved.letterheadUrl;
            break;
        }
        _uploadingAsset = null;
      });
      showSnack(context, 'Uploaded');
    } catch (e) {
      if (!mounted) return;
      setState(() => _uploadingAsset = null);
      showSnack(context, 'Upload failed: $e');
    }
  }

  Future<void> _save() async {
    final org = _org;
    if (org == null) return;
    org
      ..nameArabic = _nameArabic.text.trim()
      ..brandColor = _brandColor.text.trim().replaceAll('#', '').isEmpty ? '0F3284' : _brandColor.text.trim().replaceAll('#', '')
      ..defaultPdfTemplate = _template;
    setState(() => _saving = true);
    try {
      final saved = await Database.saveOrganization(org);
      if (!mounted) return;
      setState(() {
        _org = saved;
        _brandColor.text = saved.brandColor;
        _saving = false;
      });
      showSnack(context, 'Branding updated');
    } catch (e) {
      if (!mounted) return;
      setState(() => _saving = false);
      showSnack(context, 'Error: $e');
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) return const Center(child: CircularProgressIndicator());
    if (_error != null) return Center(child: Text('Error: $_error', style: TextStyle(color: AppTheme.danger)));
    final org = _org!;
    return ModulePage(
      title: 'Branding',
      subtitle: 'How your organization appears on generated quotes, invoices, and letters.',
      actions: [
        ElevatedButton(
          onPressed: _saving ? null : _save,
          child: Text(_saving ? 'Saving…' : 'Save changes'),
        ),
      ],
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SectionCard(
            title: 'Document template',
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Labeled(
                  label: 'PDF template',
                  child: DropdownButtonFormField<String>(
                    initialValue: _template,
                    items: const [
                      DropdownMenuItem(value: 'letterhead', child: Text('Letterhead (image-based)')),
                      DropdownMenuItem(value: 'modern', child: Text('Modern (data-driven)')),
                    ],
                    onChanged: (v) => setState(() => _template = v ?? 'letterhead'),
                  ),
                ),
                const SizedBox(height: 6),
                Text(
                  _template == 'letterhead'
                      ? 'Renders your uploaded letterhead image as the page background. Falls back to the Modern layout until one is uploaded.'
                      : 'Renders your name, logo, and contact details directly -- no image upload required.',
                  style: TextStyle(fontSize: 12.5, color: AppTheme.muted),
                ),
              ],
            ),
          ),
          const SizedBox(height: 20),
          SectionCard(
            title: 'Identity',
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                TField(
                  label: 'Arabic company name (optional)',
                  controller: _nameArabic,
                  hint: 'Shown alongside the English name when set',
                ),
                const SizedBox(height: 16),
                Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
                  Expanded(
                    child: TField(
                      label: 'Brand color (hex)',
                      controller: _brandColor,
                      hint: 'e.g. 0F3284',
                      onChanged: (_) => setState(() {}),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Container(
                    width: 44,
                    height: 44,
                    margin: const EdgeInsets.only(bottom: 2),
                    decoration: BoxDecoration(
                      color: _parseHex(_brandColor.text),
                      borderRadius: BorderRadius.circular(8),
                      border: Border.all(color: AppTheme.border),
                    ),
                  ),
                ]),
              ],
            ),
          ),
          const SizedBox(height: 20),
          SectionCard(
            title: 'Assets',
            child: Column(
              children: [
                _assetRow(
                  assetType: 'logo',
                  label: 'Logo',
                  hint: 'Square mark used on documents and letters.',
                  url: org.logoUrl,
                  defaultAsset: 'assets/logo.png',
                ),
                Divider(height: 32, color: AppTheme.border),
                _assetRow(
                  assetType: 'letterhead',
                  label: 'Letterhead',
                  hint: 'Full-page background for the Letterhead template.',
                  url: org.letterheadUrl,
                  defaultAsset: 'assets/letterhead.jpeg',
                ),
                Divider(height: 32, color: AppTheme.border),
                _assetRow(
                  assetType: 'stamp',
                  label: 'Company stamp',
                  hint: 'Placed on the signature block of generated documents.',
                  url: org.stampUrl,
                ),
                Divider(height: 32, color: AppTheme.border),
                _assetRow(
                  assetType: 'signature',
                  label: 'Authorized signature',
                  hint: 'Placed alongside the stamp on the signature block.',
                  url: org.signatureUrl,
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _assetRow({
    required String assetType,
    required String label,
    required String hint,
    required String url,
    String? defaultAsset,
  }) {
    final busy = _uploadingAsset == assetType;
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _assetPreview(url, defaultAsset: defaultAsset),
        const SizedBox(width: 16),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(label, style: TextStyle(fontWeight: FontWeight.w700, fontSize: 14, color: AppTheme.text)),
              const SizedBox(height: 4),
              Text(hint, style: TextStyle(fontSize: 12.5, color: AppTheme.muted)),
              const SizedBox(height: 10),
              OutlinedButton.icon(
                onPressed: busy ? null : () => _uploadAsset(assetType),
                icon: busy
                    ? const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2))
                    : const Icon(Icons.upload_outlined, size: 16),
                label: Text(busy ? 'Uploading…' : (url.isEmpty && defaultAsset == null ? 'Upload' : 'Replace')),
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _assetPreview(String url, {String? defaultAsset}) {
    final effectiveUrl = url.trim().isNotEmpty ? url.trim() : (defaultAsset ?? '');
    if (effectiveUrl.isEmpty) {
      return Container(
        width: 88,
        height: 88,
        decoration: BoxDecoration(
          color: AppTheme.subtle,
          borderRadius: BorderRadius.circular(8),
          border: Border.all(color: AppTheme.border),
        ),
        child: Icon(Icons.image_outlined, color: AppTheme.muted),
      );
    }
    if (effectiveUrl.startsWith('assets/')) {
      return ClipRRect(
        borderRadius: BorderRadius.circular(8),
        child: Image.asset(
          effectiveUrl,
          width: 88,
          height: 88,
          fit: BoxFit.contain,
        ),
      );
    }
    return ClipRRect(
      borderRadius: BorderRadius.circular(8),
      child: CachedNetworkImage(
        imageUrl: effectiveUrl,
        width: 88,
        height: 88,
        fit: BoxFit.contain,
        placeholder: (context, url) => const SizedBox(
          width: 88,
          height: 88,
          child: Center(child: CircularProgressIndicator(strokeWidth: 2)),
        ),
        errorWidget: (context, url, error) => Container(
          width: 88,
          height: 88,
          decoration: BoxDecoration(
            color: AppTheme.subtle,
            borderRadius: BorderRadius.circular(8),
            border: Border.all(color: AppTheme.border),
          ),
          child: Icon(Icons.broken_image_outlined, color: AppTheme.muted),
        ),
      ),
    );
  }
}
