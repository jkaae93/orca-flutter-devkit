import 'package:flutter/material.dart';

class NewStatefulWidget extends StatefulWidget {
  const NewStatefulWidget({super.key});

  @override
  State<NewStatefulWidget> createState() => _NewStatefulWidgetState();
}

class _NewStatefulWidgetState extends State<NewStatefulWidget> {
  @override
  Widget build(BuildContext context) {
    return const SizedBox.shrink();
  }
}
