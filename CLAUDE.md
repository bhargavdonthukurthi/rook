# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
flutter pub get          # Install dependencies
flutter run              # Run on connected device/emulator
flutter analyze          # Lint and static analysis
flutter test             # Run tests
flutter build apk        # Build Android
flutter build web        # Build web
flutter build windows    # Build Windows
```

## Architecture

This is a Flutter multi-platform business SaaS app (Android, iOS, Web, Windows) with a layered architecture:

**Entry & Auth**
- `lib/main.dart` — initializes `AuthService`, mounts `MaterialApp` with `AuthGate`
- `lib/screens/auth_gate.dart` — routes to `LoginScreen` or `HomeShell` based on auth state
- `lib/services/auth_service.dart` — Google Sign-In with email whitelist + admin role check; extends `ChangeNotifier`

**Navigation**
- `lib/screens/home_shell.dart` — sidebar shell that index-switches between 6 modules: Dashboard, Quotes, Invoices, Employees, Offer Letters, Letters

**Data Layer**
- `lib/config.dart` — hardcoded Turso DB URL/token, Google OAuth client ID, allowed/admin email lists
- `lib/services/turso_client.dart` — thin HTTP wrapper around the Turso (serverless SQLite) REST API
- `lib/services/database.dart` — static CRUD methods for `employees`, `organization`, `documents`, `attachments` tables
- `lib/models/models.dart` — all data models: `Employee`, `Quote`, `Invoice`, `OfferLetter`, `Organization`, `DashboardStats`, `LineItem`, `Attachment`, `LetterType`

**PDF Generation**
- `lib/services/pdf_service.dart` — generates PDFs for quotes, invoices, offer letters, and employee letters (experience, relieving, promotion, warning, termination, etc.)
- `lib/services/pdf_saver.dart` — handles file I/O for saving/opening PDFs

**UI Patterns**
- State management: `ChangeNotifier` (AuthService) + `setState` in screens — no external state management library
- `lib/widgets/common.dart` — `SectionCard` (bordered card) and `ModulePage` (standard page layout) used across all screens
- `lib/theme/app_theme.dart` — Material 3 theme with custom palette, consistent `TextTheme`, `InputDecoration`, and button styles

## Configuration

All secrets live in `lib/config.dart` (Turso token, Google OAuth client ID, email whitelists). Role-based access is enforced by comparing the signed-in user's email against `adminEmails` and `allowedEmails` lists in that file.
