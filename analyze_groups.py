import os
import json

SVG_DIR = "openpaint-measurement-guides/measurement-guides"
files = [f for f in os.listdir(SVG_DIR) if f.endswith('.svg')]

groups = {}
ungrouped = []

for f in files:
    parts = f.replace('.svg', '').split('_', 1)
    if len(parts) == 2 and parts[0] in ['Front', 'Back', 'Side']:
        view = parts[0]
        model = parts[1]
        
        if model not in groups:
            groups[model] = {}
        groups[model][view] = f
    else:
        ungrouped.append(f)

print(f"Total files: {len(files)}")
print(f"Total groups (models with at least 1 view): {len(groups)}")
print(f"Ungrouped files: {len(ungrouped)}")

# Check completeness
complete_sets = 0
for model, views in groups.items():
    if len(views) == 3:
        complete_sets += 1
        
print(f"Models with Front, Back, and Side: {complete_sets}")

# Print a few examples
print("\nExample complete sets:")
count = 0
for model, views in groups.items():
    if len(views) == 3 and count < 3:
        print(f"Model {model}:")
        print(f"  Front: {views.get('Front')}")
        print(f"  Back:  {views.get('Back')}")
        print(f"  Side:  {views.get('Side')}")
        count += 1
