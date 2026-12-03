import 'package:flutter/services.dart';
import 'package:razorpay_flutter/razorpay_flutter.dart' show Razorpay;

class CheckoutException implements Exception {
  final String message;
  const CheckoutException(this.message);
}

class CheckoutPayment {
  final String id;
  final String signature;
  const CheckoutPayment(this.id, this.signature);
}

class PaymentService {
  static const _channel = MethodChannel('razorpay_flutter');

  Future<CheckoutPayment> openCheckout({
    required String orderId,
    required int amountPaise,
    required String keyId,
    String name = 'STARQ',
    String description = 'Service Booking',
    String? prefillEmail,
    String? prefillContact,
  }) async {
    if (orderId.isEmpty || keyId.isEmpty || amountPaise <= 0) {
      throw const CheckoutException('The server did not provide a valid payment order.');
    }
    final options = <String, Object>{
      'key': keyId,
      'amount': amountPaise,
      'name': name,
      'order_id': orderId,
      'description': description,
      'timeout': 180, // in seconds
      'prefill': {
        if (prefillContact != null && prefillContact.isNotEmpty) 'contact': prefillContact,
        if (prefillEmail != null && prefillEmail.isNotEmpty) 'email': prefillEmail,
      },
      'theme': {
        'color': '#E2000C',
      },
    };

    // The package's Dart open() is async void. Await its native reply directly so
    // launch errors and checkout completion share the same lifecycle.
    final Map<Object?, Object?>? reply;
    try {
      reply = await _channel.invokeMapMethod<Object?, Object?>('open', options);
    } on PlatformException {
      throw const CheckoutException('Could not open Razorpay. Try again from this booking.');
    } on MissingPluginException {
      throw const CheckoutException('Razorpay checkout is unavailable on this device.');
    }
    final data = reply?['data'];
    if (reply?['type'] == 0 && data is Map) {
      final paymentId = data['razorpay_payment_id'];
      final signature = data['razorpay_signature'];
      if (data['razorpay_order_id'] == orderId &&
          paymentId is String && paymentId.isNotEmpty &&
          signature is String && signature.isNotEmpty) {
        return CheckoutPayment(paymentId, signature);
      }
      throw const CheckoutException('Payment could not be verified. Check this booking before paying again.');
    }
    if (reply?['type'] == 1 && data is Map && data['code'] == Razorpay.PAYMENT_CANCELLED) {
      throw const CheckoutException('You closed Razorpay. Check this booking before trying again.');
    }
    throw const CheckoutException('Payment was not completed. If you were debited, check My Bookings or contact support.');
  }
}
