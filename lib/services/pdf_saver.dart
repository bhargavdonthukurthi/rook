import 'dart:io';
import 'package:flutter/foundation.dart';
import 'package:path_provider/path_provider.dart';
import 'package:open_filex/open_filex.dart';
import 'package:printing/printing.dart';
import 'package:url_launcher/url_launcher.dart';

class PdfSaver {
  static Future<String> saveAndOpen(Uint8List bytes, String filename) async {
    if (kIsWeb) {
      await Printing.sharePdf(bytes: bytes, filename: filename);
      return filename;
    }
    
    final dir = await getTemporaryDirectory();
    final file = File('${dir.path}/$filename');
    await file.writeAsBytes(bytes);
    
    if (!kIsWeb && (Platform.isWindows || Platform.isMacOS || Platform.isLinux)) {
      final fileUri = Uri.file(file.path);
      try {
        if (await canLaunchUrl(fileUri)) {
          await launchUrl(fileUri);
          return file.path;
        }
      } catch (e) {
        debugPrint('[PdfSaver] url_launcher failed: $e');
      }
    }
    
    final result = await OpenFilex.open(file.path);
    if (result.type != ResultType.done) {
      throw Exception('Could not open file: ${result.message}');
    }
    return file.path;
  }
}
