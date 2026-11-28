import 'package:starq_app/core/network/api_client.dart';
import 'package:starq_app/core/network/api_endpoints.dart';
import 'package:starq_app/core/utils/json_helpers.dart';
import 'package:starq_app/features/rewards/domain/rewards_model.dart';

class RewardsRepository {
  final ApiClient _api = ApiClient();

  Future<RewardAccount> load() async {
    final res = await _api.get(ApiEndpoints.rewards);
    return RewardAccount.fromJson(asJsonMap(asJsonMap(res.data)['data']));
  }

  Future<void> redeem(String rewardId, {String? idempotencyKey}) async {
    final payload = <String, dynamic>{'reward_id': rewardId};
    if (idempotencyKey != null && idempotencyKey.trim().isNotEmpty) {
      payload['idempotencyKey'] = idempotencyKey.trim();
    }
    await _api.post(ApiEndpoints.redeemReward, data: payload);
  }
}
