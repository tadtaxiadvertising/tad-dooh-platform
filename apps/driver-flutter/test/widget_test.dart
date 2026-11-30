import 'package:flutter_test/flutter_test.dart';
import 'package:tad_driver/main.dart';
import 'package:tad_driver/widgets/tad_brand_logo.dart';

void main() {
  testWidgets('Login screen renders brand title', (WidgetTester tester) async {
    await tester.pumpWidget(const TadDriverApp());
    expect(find.byType(TadBrandLogo), findsOneWidget);
    expect(find.text('INICIAR SESIÓN'), findsOneWidget);
  });
}
