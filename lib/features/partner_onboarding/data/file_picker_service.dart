import 'package:file_picker/file_picker.dart';

class PickedFileData {
  final String name;
  final List<int> bytes;
  final int size;
  final String extension;

  PickedFileData({
    required this.name,
    required this.bytes,
    required this.size,
    required this.extension,
  });
}

typedef FilePickerHandler = Future<PickedFileData?> Function({
  required List<String> allowedExtensions,
  required String typeLabel,
});

Future<PickedFileData?> defaultFilePicker({
  required List<String> allowedExtensions,
  required String typeLabel,
}) async {
  try {
    final result = await FilePicker.platform.pickFiles(
      type: FileType.custom,
      allowedExtensions: allowedExtensions,
      withData: true,
    );

    if (result == null || result.files.isEmpty) {
      return null;
    }

    final file = result.files.first;
    final bytes = file.bytes;
    if (bytes == null || bytes.isEmpty) {
      return null;
    }

    final ext = (file.extension ?? '').toLowerCase();
    return PickedFileData(
      name: file.name,
      bytes: bytes,
      size: file.size,
      extension: ext,
    );
  } catch (_) {
    return null;
  }
}
