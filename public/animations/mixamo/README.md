# Optional Mixamo motion

The supplied `teci_pilot.obj` contains no animation clips. Idle, Run, and Death work without downloads using clips generated for the trooper's rig. To replace them with motion capture, select **Y Bot** in Mixamo's Characters tab, then download the following animations for that same character:

| Animation search name | Local file |
| --- | --- |
| Idle (standing) | `public/animations/mixamo/Idle.fbx` |
| Running (enable **In Place**) | `public/animations/mixamo/Run.fbx` |
| Falling Back Death | `public/animations/mixamo/Death.fbx` |

Use **FBX Binary**, **With Skin** (for the reference bind pose), **30 FPS**, and **Keyframe Reduction: None**. Keep the `.fbx` extension and the capitalization above. Reload the game after adding files. Each take is retargeted once to the trooper's skeleton; the console lists its source clip name and which playback states use it. Missing files leave only their corresponding states on the fallback. Locomotion stays in place so the multiplayer simulation, not the animation, moves the player.
