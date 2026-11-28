import 'package:dio/dio.dart';
import '../../../../core/network/api_client.dart';

class PartnerApplicationRepository {
  final ApiClient _apiClient;

  PartnerApplicationRepository(this._apiClient);

  Future<Map<String, dynamic>> fetchStatus() async {
    final response = await _apiClient.get('/partners/application-status');
    if (response.data is Map<String, dynamic>) {
      return response.data as Map<String, dynamic>;
    }
    return Map<String, dynamic>.from(response.data as Map);
  }

  Future<Map<String, dynamic>> uploadDocument({
    required String documentType,
    required List<int> fileBytes,
    required String fileName,
  }) async {
    final formData = FormData.fromMap({
      'documentType': documentType,
      'file': MultipartFile.fromBytes(
        fileBytes,
        filename: fileName,
      ),
    });

    final response = await _apiClient.post(
      '/partners/upload-document',
      data: formData,
    );

    if (response.data is Map<String, dynamic>) {
      return response.data as Map<String, dynamic>;
    }
    return Map<String, dynamic>.from(response.data as Map);
  }

  Future<Map<String, dynamic>> submitApplication({
    required String fullName,
    required String email,
    required String address,
    required String city,
    required String pinCode,
    required String idDocumentType,
    List<int>? photoBytes,
    String? photoName,
    List<int>? docBytes,
    String? docName,
    String? profilePhotoPath,
    String? idDocumentPath,
  }) async {
    final map = <String, dynamic>{
      'fullName': fullName.trim(),
      'email': email.trim().toLowerCase(),
      'address': address.trim(),
      'city': city.trim(),
      'pinCode': pinCode.trim(),
      'idDocumentType': idDocumentType,
    };

    if (profilePhotoPath != null && profilePhotoPath.isNotEmpty) {
      map['profilePhotoPath'] = profilePhotoPath;
    } else if (photoBytes != null) {
      map['profilePhoto'] = MultipartFile.fromBytes(
        photoBytes,
        filename: photoName ?? 'photo.jpg',
      );
    }

    if (idDocumentPath != null && idDocumentPath.isNotEmpty) {
      map['idDocumentPath'] = idDocumentPath;
    } else if (docBytes != null) {
      map['idDocument'] = MultipartFile.fromBytes(
        docBytes,
        filename: docName ?? 'document.pdf',
      );
    }

    final formData = FormData.fromMap(map);

    final response = await _apiClient.post(
      '/partners/apply',
      data: formData,
    );

    if (response.data is Map<String, dynamic>) {
      return response.data as Map<String, dynamic>;
    }
    return Map<String, dynamic>.from(response.data as Map);
  }
}
