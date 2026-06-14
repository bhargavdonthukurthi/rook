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

  static const String tursoToken = 'eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJhIjoicnciLCJleHAiOjE3ODMxNTcyODEsImlhdCI6MTc4MDU2NTI4MSwiaWQiOiIwMTllOTFmNS1iNTAxLTc3MTktODMwMy1hNzdmOWIxY2QxN2QiLCJyaWQiOiI2MWM3N2Y5Yi0xOGUxLTRmNWYtYmI3OS0zNjllODY5ZDg5NGMifQ.Hya7EeMjStBw3mmYozkAvU82gxK58YmyNZjsev3sUuFP_0vByeYILWlcdvU5dYIXSm-l1iD5_CqADhtpBgUmCw';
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
