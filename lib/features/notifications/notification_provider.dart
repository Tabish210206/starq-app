import 'package:flutter/foundation.dart';
import 'package:starq_app/core/errors/app_exception.dart';
import 'package:starq_app/core/network/api_client.dart';

class AppNotification {
  final String id;
  final String title;
  final String body;
  final String type;
  final String? bookingId;
  final DateTime createdAt;
  final bool isRead;

  const AppNotification({
    required this.id,
    required this.title,
    required this.body,
    required this.type,
    required this.createdAt,
    this.bookingId,
    this.isRead = false,
  });

  factory AppNotification.fromJson(Map<String, dynamic> json) => AppNotification(
        id: json['id']?.toString() ?? '',
        title: json['title']?.toString() ?? '',
        body: json['body']?.toString() ?? '',
        type: json['type']?.toString() ?? '',
        bookingId: json['bookingId']?.toString(),
        createdAt: DateTime.tryParse(json['createdAt']?.toString() ?? '') ?? DateTime.now(),
        isRead: json['readAt'] != null,
      );

  AppNotification read() => AppNotification(
        id: id, title: title, body: body, type: type, bookingId: bookingId, createdAt: createdAt, isRead: true);
}

class NotificationProvider extends ChangeNotifier {
  final ApiClient _api;
  NotificationProvider(this._api);

  List<AppNotification> _items = [];
  List<AppNotification> get items => _items;
  int get unread => _items.where((n) => !n.isRead).length;
  bool _isLoading = false;
  bool get isLoading => _isLoading;
  String? _error;
  String? get error => _error;
  int _session = 0;

  Future<void> refresh() async {
    final session = _session;
    _isLoading = true;
    notifyListeners();
    try {
      final res = await _api.get('/notifications');
      if (session != _session) return;
      _items = (res.data as List)
          .whereType<Map>()
          .map((e) => AppNotification.fromJson(Map<String, dynamic>.from(e)))
          .toList();
      _error = null;
    } catch (e) {
      if (session != _session) return;
      _error = e is AppException ? e.message : 'Could not load notifications.';
    } finally {
      if (session == _session) {
        _isLoading = false;
        notifyListeners();
      }
    }
  }

  Future<void> markRead(AppNotification item) async {
    if (item.isRead) return;
    _items = [for (final n in _items) n.id == item.id ? n.read() : n];
    notifyListeners();
    try {
      await _api.patch('/notifications/${item.id}/read');
    } catch (_) {
      // Reading is cosmetic; the next refresh shows the server's view.
    }
  }

  Future<void> markAllRead() async {
    _items = [for (final n in _items) n.read()];
    notifyListeners();
    try {
      await _api.patch('/notifications/read-all');
    } catch (_) {
      await refresh();
    }
  }

  /// Forgets one account's messages when it signs out.
  void clear() {
    _session++;
    _items = [];
    _error = null;
    _isLoading = false;
    notifyListeners();
  }
}
