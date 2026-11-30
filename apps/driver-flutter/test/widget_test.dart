import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tad_driver/features/auth/login_screen_v2.dart';
import 'package:tad_driver/widgets/tad_brand_logo.dart';

void main() {
  testWidgets('Login V2 renders branding and empty credentials', (tester) async {
    await tester.pumpWidget(const MaterialApp(home: LoginScreenV2()));
    await tester.pumpAndSettle();

    expect(find.byType(TadBrandLogo), findsOneWidget);
    expect(find.text('Iniciar sesión'), findsOneWidget);
    expect(find.text('ENTRAR'), findsOneWidget);

    final fields = tester.widgetList<TextField>(find.byType(TextField)).toList();
    expect(fields, hasLength(2));
    for (final field in fields) {
      expect(field.controller!.text, isEmpty);
    }
    expect(fields.last.obscureText, isTrue);
    expect(tester.takeException(), isNull);
  });
}
