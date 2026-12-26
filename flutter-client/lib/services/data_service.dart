import 'dart:collection';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:freezed_annotation/freezed_annotation.dart';
import 'package:http/http.dart' as http;
import 'package:riverpod_annotation/riverpod_annotation.dart';

import '../global_settings.dart';
import 'datatype_service.dart';

part 'data_service.freezed.dart';
part 'data_service.g.dart';

@riverpod
Future<List<PublicData>> getDataWithRunId(
  Ref ref, {
  required String topic,
  required int runId,
}) async {
  final Uri conn = ref.watch(connectionControlProvider).socketUri;
  final http.Response response = await http.get(
    Uri.parse('$conn/data/${Uri.encodeComponent(topic)}/$runId'),
  );
  return _parseRunDataPoints(response.body);
}

@riverpod
Future<Map<String, List<PublicData>>> getMultiDataWithRunId(
  Ref ref, {
  required HashSet<PublicDataType> topics,
  required int runId,
}) async {
  final Uri conn = ref.watch(connectionControlProvider).socketUri;
  final Map<String, List<PublicData>> data = <String, List<PublicData>>{};
  for (final PublicDataType topic in topics) {
    final http.Response response = await http.get(
      Uri.parse('$conn/data/${Uri.encodeComponent(topic.name)}/$runId'),
    );
    data[topic.name] = _parseRunDataPoints(response.body);
  }
  return data;
}

/// Parse the points out of a run data response, which wraps them as
/// `{"downsampling": {...}, "points": [...]}`
List<PublicData> _parseRunDataPoints(String body) {
  final Map<String, dynamic> json = jsonDecode(body) as Map<String, dynamic>;
  final Iterable<dynamic> points = json['points'] as Iterable<dynamic>;
  return List<PublicData>.from(
    points.map((dynamic item) => PublicData.fromJson(item)),
  );
}

/// A data point, as given from Scylla
@freezed
abstract class PublicData with _$PublicData {
  const factory PublicData({required List<double> values, required int time}) =
      _PublicData;

  factory PublicData.fromJson(Map<String, Object?> json) =>
      _$PublicDataFromJson(json);
}
