import 'dart:math' as math;

import 'package:flutter/material.dart';

/// Keeps the whole app clear of Android's navigation buttons or gesture bar.
///
/// Android 15 and later draw apps edge to edge, so anything pinned to the bottom ends up under the
/// system buttons. This wraps the app's Navigator, so every screen, sheet, dialog, snackbar and
/// button is covered and screens must not add their own system-bar padding. The top is left to each
/// screen's app bar or SafeArea.
class SystemBarInset extends StatelessWidget {
  final Widget child;
  const SystemBarInset({super.key, required this.child});

  @override
  Widget build(BuildContext context) {
    final media = MediaQuery.of(context);
    final bars = media.viewPadding.copyWith(top: 0);
    return ColoredBox(
      color: Colors.white,
      child: Padding(
        padding: bars,
        child: MediaQuery(
          data: media.copyWith(
            size: Size(media.size.width - bars.horizontal, media.size.height - bars.bottom),
            padding: media.padding.copyWith(left: 0, right: 0, bottom: 0),
            viewPadding: media.viewPadding.copyWith(left: 0, right: 0, bottom: 0),
            // The keyboard is measured from the screen edge, and this strip is already below the app.
            viewInsets: media.viewInsets.copyWith(bottom: math.max(0, media.viewInsets.bottom - bars.bottom)),
          ),
          child: child,
        ),
      ),
    );
  }
}
