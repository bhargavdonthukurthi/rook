---
name: flutter-clean-architecture
description: Trigger when designing, developing, or refactoring Flutter applications, state management (Bloc/Riverpod), repository patterns, network clients (Dio), offline caching, and responsive SaaS dashboards.
---

# Flutter Clean Architecture Skill

## Core Architecture Layers
1. **Presentation Layer**: Widgets, Screens, and State Notifiers/Blocs. Presentation must NOT make direct API calls or contain database logic.
2. **Domain Layer**: Pure Dart entities and abstract repository contracts. Free of UI and framework dependencies.
3. **Data Layer**: Concrete repository implementations, Data Sources (Remote via Dio, Local via Isar/Hive/SharedPreferences), and Model DTOs with JSON serialization (`freezed` or `json_serializable`).

## Directory Structure
```text
lib/
├── core/
│   ├── constants/
│   ├── errors/          # Custom Failures and Exceptions
│   ├── network/         # Dio client, interceptors (JWT refresh, auth headers)
│   └── theme/           # App themes and design tokens
├── features/
│   └── <feature_name>/
│       ├── data/
│       │   ├── datasources/
│       │   ├── models/
│       │   └── repositories/
│       ├── domain/
│       │   ├── entities/
│       │   └── repositories/
│       └── presentation/
│           ├── controllers/   # BLoC / Riverpod StateNotifier
│           ├── screens/
│           └── widgets/
└── main.dart
```

A repository implementation in `data/repositories/` always returns the `domain/entities/` type, mapping away any DTO/JSON model — the `domain` layer must never import from `data`.

<!--
TODO (content not yet supplied): the skill description also promises concrete
Bloc/Riverpod state-notifier patterns, Dio client/interceptor code, and
offline-caching (Isar/Hive) recipes. Only the layer definitions and directory
structure above were provided — add worked examples before relying on this
skill to cover those areas.
-->
