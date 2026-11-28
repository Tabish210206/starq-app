class Quote {
  final String serviceName;
  final double basePrice;
  final double addonsTotal;
  final double subtotal;
  final double taxes;
  final double total;
  final double discount;
  final int maxPointsRedeemable;
  final List<dynamic> addons;

  Quote({
    required this.serviceName,
    required this.basePrice,
    required this.addonsTotal,
    required this.subtotal,
    required this.taxes,
    required this.total,
    this.discount = 0.0,
    this.maxPointsRedeemable = 0,
    required this.addons,
  });

  factory Quote.fromJson(Map<String, dynamic> json) {
    return Quote(
      serviceName: json['serviceName'] ?? '',
      basePrice: (json['basePrice'] as num?)?.toDouble() ?? 0.0,
      addonsTotal: (json['addonsTotal'] as num?)?.toDouble() ?? 0.0,
      subtotal: (json['subtotal'] as num?)?.toDouble() ?? 0.0,
      taxes: (json['taxes'] as num?)?.toDouble() ?? 0.0,
      total: (json['total'] as num?)?.toDouble() ?? 0.0,
      discount: (json['discount'] as num?)?.toDouble() ?? 0.0,
      maxPointsRedeemable: (json['maxPointsRedeemable'] as num?)?.toInt() ?? 0,
      addons: json['addons'] ?? [],
    );
  }
}
