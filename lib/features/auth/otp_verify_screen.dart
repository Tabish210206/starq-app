import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:provider/provider.dart';
import 'package:starq_app/features/auth/presentation/auth_provider.dart';

/// Shared OTP entry screen.
///
/// args:
///   purpose      : 'REGISTER' | 'LOGIN'
///   phone        : mobile number the OTP was sent to
///   devOtp       : (development only) OTP returned by the server when no SMS provider is set
///   resendIn     : seconds before resend is allowed
///   fullName/email/password/referralCode : registration details (REGISTER only)
class OtpVerifyScreen extends StatefulWidget {
  final Map<String, dynamic> args;
  const OtpVerifyScreen({super.key, required this.args});

  @override
  State<OtpVerifyScreen> createState() => _OtpVerifyScreenState();
}

class _OtpVerifyScreenState extends State<OtpVerifyScreen> {
  static const _brand = Color(0xFFE31B38);
  final _controller = TextEditingController();
  final _focus = FocusNode();
  Timer? _timer;
  int _secondsLeft = 30;
  bool _resending = false;
  String? _devOtp;
  String? _error;

  String get _purpose => (widget.args['purpose'] ?? 'LOGIN').toString();
  String get _phone => (widget.args['phone'] ?? '').toString();

  @override
  void initState() {
    super.initState();
    _devOtp = widget.args['devOtp']?.toString();
    final r = widget.args['resendIn'];
    _startTimer(r is int ? r : 30);
    WidgetsBinding.instance.addPostFrameCallback((_) => _focus.requestFocus());
  }

  void _startTimer(int seconds) {
    _timer?.cancel();
    setState(() => _secondsLeft = seconds);
    _timer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted) return;
      if (_secondsLeft <= 1) {
        t.cancel();
        setState(() => _secondsLeft = 0);
      } else {
        setState(() => _secondsLeft--);
      }
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    _controller.dispose();
    _focus.dispose();
    super.dispose();
  }

  String get _maskedPhone {
    final digits = _phone.replaceAll(RegExp(r'\D'), '');
    final ten = digits.length >= 10 ? digits.substring(digits.length - 10) : digits;
    if (ten.length < 10) return _phone;
    return '+91 ${ten.substring(0, 2)}******${ten.substring(8)}';
  }

  Future<void> _verify() async {
    final otp = _controller.text.trim();
    if (otp.length != 6) {
      setState(() => _error = 'Enter the 6-digit OTP');
      return;
    }
    setState(() => _error = null);
    final auth = context.read<AuthProvider>();
    bool ok;
    if (_purpose == 'REGISTER') {
      ok = await auth.register(
        (widget.args['fullName'] ?? '').toString(),
        (widget.args['email'] ?? '').toString(),
        _phone,
        (widget.args['password'] ?? '').toString(),
        referralCode: widget.args['referralCode']?.toString(),
        otp: otp,
      );
    } else {
      ok = await auth.loginWithOtp(_phone, otp);
    }
    if (!mounted) return;
    if (ok) {
      // Router redirect sends the user to the right dashboard for their role.
      context.go('/home');
    } else {
      setState(() => _error = auth.error ?? 'Verification failed');
    }
  }

  Future<void> _resend() async {
    if (_secondsLeft > 0 || _resending) return;
    setState(() {
      _resending = true;
      _error = null;
    });
    try {
      final res = await context.read<AuthProvider>().sendOtp(_phone, _purpose);
      if (!mounted) return;
      _devOtp = res['devOtp']?.toString();
      final r = res['resendIn'];
      _startTimer(r is int ? r : 30);
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('OTP sent again')));
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _resending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final auth = context.watch<AuthProvider>();
    final busy = auth.isLoading && !auth.isInitializing;

    return Scaffold(
      backgroundColor: const Color(0xFFFAF7F7),
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        leading: IconButton(
          icon: const Icon(Icons.arrow_back_ios_new, size: 18),
          onPressed: () => context.canPop() ? context.pop() : context.go('/sign-in'),
        ),
      ),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Container(
                padding: const EdgeInsets.all(24),
                decoration: BoxDecoration(
                  color: Colors.white,
                  borderRadius: BorderRadius.circular(28),
                  boxShadow: [
                    BoxShadow(color: Colors.black.withValues(alpha: 0.04), blurRadius: 20, offset: const Offset(0, 6)),
                  ],
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Container(
                      width: 56,
                      height: 56,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(color: _brand.withValues(alpha: 0.1), shape: BoxShape.circle),
                      child: const Icon(Icons.sms_outlined, color: _brand, size: 28),
                    ),
                    const SizedBox(height: 16),
                    Text('Verify your number',
                        style: GoogleFonts.inter(fontSize: 24, fontWeight: FontWeight.w700, color: const Color(0xFF0F172A))),
                    const SizedBox(height: 6),
                    Text('Enter the 6-digit code sent to $_maskedPhone',
                        style: GoogleFonts.inter(fontSize: 14, color: const Color(0xFF64748B))),
                    if (_devOtp != null && _devOtp!.isNotEmpty) ...[
                      const SizedBox(height: 12),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                        decoration: BoxDecoration(
                          color: const Color(0xFFFFFBEB),
                          borderRadius: BorderRadius.circular(10),
                          border: Border.all(color: const Color(0xFFFCD34D)),
                        ),
                        child: Text(
                          'Test mode (no SMS provider yet): your OTP is $_devOtp',
                          style: GoogleFonts.inter(fontSize: 12.5, color: const Color(0xFF92400E), fontWeight: FontWeight.w600),
                        ),
                      ),
                    ],
                    const SizedBox(height: 22),
                    TextField(
                      controller: _controller,
                      focusNode: _focus,
                      keyboardType: TextInputType.number,
                      textAlign: TextAlign.center,
                      maxLength: 6,
                      autofillHints: const [AutofillHints.oneTimeCode],
                      inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                      style: GoogleFonts.inter(fontSize: 28, fontWeight: FontWeight.w700, letterSpacing: 14),
                      decoration: InputDecoration(
                        counterText: '',
                        hintText: '••••••',
                        errorText: _error,
                        filled: true,
                        fillColor: const Color(0xFFF8FAFC),
                        border: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: BorderSide.none),
                      ),
                      onChanged: (v) {
                        if (v.length == 6 && !busy) _verify();
                      },
                    ),
                    const SizedBox(height: 18),
                    SizedBox(
                      height: 52,
                      child: ElevatedButton(
                        onPressed: busy ? null : _verify,
                        style: ElevatedButton.styleFrom(
                          backgroundColor: _brand,
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                        ),
                        child: busy
                            ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2.2, color: Colors.white))
                            : Text(_purpose == 'REGISTER' ? 'Verify & Create Account' : 'Verify & Login',
                                style: GoogleFonts.inter(fontSize: 16, fontWeight: FontWeight.w600, color: Colors.white)),
                      ),
                    ),
                    const SizedBox(height: 14),
                    Center(
                      child: _secondsLeft > 0
                          ? Text('Resend OTP in ${_secondsLeft}s',
                              style: GoogleFonts.inter(fontSize: 13.5, color: const Color(0xFF64748B)))
                          : TextButton(
                              onPressed: _resending ? null : _resend,
                              child: Text(_resending ? 'Sending…' : 'Resend OTP',
                                  style: GoogleFonts.inter(fontWeight: FontWeight.w600, color: _brand)),
                            ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
