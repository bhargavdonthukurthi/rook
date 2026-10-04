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


## State Management (Riverpod Example)
```dart
final invoiceProvider = StateNotifierProvider<InvoiceNotifier, AsyncValue<List<Invoice>>>((ref) {
  return InvoiceNotifier(ref.watch(invoiceRepositoryProvider));
});

class InvoiceNotifier extends StateNotifier<AsyncValue<List<Invoice>>> {
  final InvoiceRepository _repository;
  InvoiceNotifier(this._repository) : super(const AsyncValue.loading());

  Future<void> fetchInvoices() async {
    try {
      final result = await _repository.getInvoices();
      state = AsyncValue.data(result);
    } catch (e, stack) {
      state = AsyncValue.error(e, stack);
    }
  }
}
```

## Network Client & Interceptors (Dio Example)
```dart
final dioProvider = Provider<Dio>((ref) {
  final dio = Dio(BaseOptions(baseUrl: 'https://api.example.com'));
  dio.interceptors.add(InterceptorsWrapper(
    onRequest: (options, handler) async {
      final token = await ref.read(secureStorageProvider).read(key: 'jwt');
      options.headers['Authorization'] = 'Bearer $token';
      return handler.next(options);
    },
    onError: (DioException e, handler) async {
      if (e.response?.statusCode == 401) {
        // Trigger token refresh logic
      }
      return handler.next(e);
    }
  ));
  return dio;
});
```

## Offline Caching (Isar Example)
```dart
@Collection()
class LocalInvoice {
  Id id = Isar.autoIncrement;
  late String reference;
  late double totalAmount;

  // Mapping from Domain Entity
  LocalInvoice.fromEntity(Invoice entity) {
    reference = entity.reference;
    totalAmount = entity.total;
  }
}
```
