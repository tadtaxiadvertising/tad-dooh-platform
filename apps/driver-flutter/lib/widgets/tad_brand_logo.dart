import 'package:flutter/material.dart';

/// Bundled brand artwork: no network or external font is required.
class TadBrandLogo extends StatelessWidget {
  const TadBrandLogo({super.key});

  @override
  Widget build(BuildContext context) => Image.asset(
        'assets/brand/tad-logo-dark.png',
        width: 225,
        height: 50,
        fit: BoxFit.contain,
        semanticLabel: 'TAD Driver',
      );
}
