class AppUser {
  final String username;
  final String password;
  final String displayName;
  final String email;
  final bool isAdmin;
  const AppUser({
    required this.username,
    required this.password,
    required this.displayName,
    required this.email,
    this.isAdmin = false,
  });
}

class Config {
  static const String tursoUrl = 'libsql://business-saas-test-bhargavdonthukurthi.aws-ap-south-1.turso.io:443';

  static const String ociParUrl =
      'https://objectstorage.ap-hyderabad-1.oraclecloud.com/p/Ys8GZuTwAH_H-VV1Hyljc_-bNaqS7z5954ItISRqDw2bLU1wfYP9a9-JwqjC3a8-/n/ax9pie36o4ww/b/business-saas/o/';

  static const String tursoToken = 'eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJhIjoicnciLCJpYXQiOjE3ODM3NjcyNDAsImlkIjoiMDE5ZTkxZjUtYjUwMS03NzE5LTgzMDMtYTc3ZjliMWNkMTdkIiwia2lkIjoibUpKZjA4WkRXOEx4YU4tQzBBZl91NTNUM2hvc0FCOUtWVlFPSUJUZ3FfUSIsInJpZCI6IjYxYzc3ZjliLTE4ZTEtNGY1Zi1iYjc5LTM2OWU4NjlkODk0YyJ9.g6zAUzyzrF4PFwxLYdy0h0JR1twIp-3MdXYCkypGr2YaSQrj90stwShQ5MNvmOhiYBrx128IdCT2ISzOGakfAg';
  static const String zohoClientId = '1000.HI7FDRJOMFIZOGKNYGZ511F6CADAFH'; // Add your Zoho Client ID here
  static const String zohoClientSecret = '2422e781fec2f84cf1f313c0f4010246998a467c9d'; // Add your Zoho Client Secret here
  static const String zohoRedirectUri = 'http://localhost:8080/zoho-callback';
  static const String zohoAccountsUrl = 'https://accounts.zoho.com'; // E.g., accounts.zoho.in, accounts.zoho.eu
  
  static const List<AppUser> users = [
    AppUser(
      username: 'admin',
      password: 'admin123',
      displayName: 'Bhargav Donthukurthi',
      email: 'bhargavdontukurthi@gmail.com',
      isAdmin: true,
    ),
  ];

  static AppUser? authenticate(String username, String password) {
    final u = username.trim().toLowerCase();
    for (final user in users) {
      if (user.username.toLowerCase() == u && user.password == password) {
        return user;
      }
    }
    return null;
  }
}
