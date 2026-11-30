import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tad_driver/widgets/tad_brand_logo.dart';

void main() {
  testWidgets('TAD logo is bundled and accessible', (tester) async {
    await tester.pumpWidget(const MaterialApp(home: TadBrandLogo()));
    final image = tester.widget<Image>(find.byType(Image));
    expect(image.semanticLabel, 'TAD Driver');
    expect((image.image as AssetImage).assetName, 'assets/brand/tad-logo-dark.png');
    expect(image.fit, BoxFit.contain);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
  });
}
